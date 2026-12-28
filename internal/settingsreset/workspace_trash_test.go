package settingsreset

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/testutil/resetfixture"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

func seedTrashMember(t *testing.T, o *Owners, slug, parent, kind string) string {
	t.Helper()
	now := time.Now().UTC()
	mustPreview(t, session.NewSQLiteStore(o.Database).CreateWorkspace(t.Context(), &session.Workspace{
		ID: slug, Name: slug, FolderSlug: slug, ParentID: parent, Kind: session.WorkspaceKind(kind), OwnerUserID: "local", CreatedAt: now, UpdatedAt: now, Status: session.WorkspaceStatusActive,
	}))
	mustPreview(t, workspacecontinuity.NewLocalStore(o.Database).RegisterNative(t.Context(), slug))
	mustPreview(t, o.Workspaces.Save(&workspace.Workspace{ID: slug, Name: slug, FolderSlug: slug, ParentID: parent, Kind: kind, OwnerUserID: "local", CreatedAt: now, UpdatedAt: now, Status: workspace.StatusActive}))
	return o.Workspaces.RegisteredFolderPaths()[slug]
}

func trashFixture(t *testing.T) (*resetfixture.Fixture, *Owners, *Planner) {
	t.Helper()
	f, o, p := previewFixture(t)
	requireArchiveFS(t, o)
	root := f.Paths().DataDir
	mustPreview(t, o.Config.SetTemplatesRoot(filepath.Join(root, "templates")))
	mustPreview(t, o.Config.Save())
	t.Setenv("ORI_TEMPLATES_DIR", filepath.Join(root, "templates"))
	t.Setenv("WORKFLOW_TEMPLATES_DIR", filepath.Join(root, "workflow_templates"))
	o.FreshTargets = fixtureFreshTargets(root)
	seedArchiveHQ(t, o)
	// Mirror production references. A group links files/ and a generated
	// project takes over as primary while keeping its workspace root.
	group := seedTrashMember(t, o, "albums", "", "group")
	song := seedTrashMember(t, o, "song", "albums", "workspace")
	project := filepath.Join(song, "demo")
	mustPreview(t, os.Mkdir(project, 0o700))
	ws, err := o.Workspaces.Get("song")
	mustPreview(t, err)
	ws.ProjectPath = "demo"
	mustPreview(t, o.Workspaces.Save(ws))
	_, err = o.Database.ExecContext(t.Context(), `UPDATE workspaces SET shared_data='{"primary_directory_id":"files"}',
 directory_references_json=json_array(json_object('id','files','path',?)) WHERE id='albums'`, filepath.Join(group, "files"))
	mustPreview(t, err)
	_, err = o.Database.ExecContext(t.Context(), `UPDATE workspaces SET shared_data='{"primary_directory_id":"project","project_directory_id":"project"}',
 directory_references_json=json_array(json_object('id','self','path',?),json_object('id','project','path',?)) WHERE id='song'`, song, project)
	mustPreview(t, err)
	_, err = o.Database.ExecContext(t.Context(), `DELETE FROM continuity_attachments WHERE workspace_id IN ('albums','song')`)
	mustPreview(t, err)
	mustPreview(t, f.WriteFile("projects/loose.txt", []byte("user file")))
	return f, o, p
}

func reviewTrash(t *testing.T, p *Planner) Preview {
	t.Helper()
	view, err := p.CreateWithOptions(t.Context(), IntentStartFresh, nil, PreviewOptions{WorkspaceFolders: "trash"})
	mustPreview(t, err)
	if len(view.Blockers) > 0 || view.HQArchive != nil || view.WorkspaceFolders == nil || !view.WorkspaceFolders.Trash {
		t.Fatalf("unexpected review: %+v, %+v", view.WorkspaceFolders, view.Blockers)
	}
	return view
}

func TestWorkspaceTrashReviewExcludesUnsafeFoldersAndBindsIdentity(t *testing.T) {
	f, o, p := trashFixture(t)
	ctx := t.Context()
	unknown := seedTrashMember(t, o, "unknown", "", "workspace")
	mustPreview(t, os.WriteFile(filepath.Join(unknown, "files", "workspace.json"), []byte("{}"), 0o600))
	withVault := seedTrashMember(t, o, "protected", "", "workspace")
	mustPreview(t, os.Mkdir(filepath.Join(withVault, "mine.orivault"), 0o700))
	seedTrashMember(t, o, "linked", "", "workspace")
	seedTrashMember(t, o, "mixed", "", "group")
	seedTrashMember(t, o, "external", "mixed", "workspace")
	_, err := o.Database.ExecContext(ctx, `UPDATE workspaces SET shared_data='{"folder_import":{"enabled":true}}' WHERE id IN ('linked','external')`)
	mustPreview(t, err)
	before := treeBytes(t, f.Paths().Workspaces)
	view := reviewTrash(t, p)
	if !slices.Equal(view.WorkspaceFolders.Folders, []string{"albums", fixtureHQSlug}) || view.WorkspaceFolders.Kept != 6 {
		t.Fatalf("wrong eligible list: %+v", view.WorkspaceFolders)
	}
	if !reflect.DeepEqual(treeBytes(t, f.Paths().Workspaces), before) {
		t.Fatal("preview changed files")
	}
	target, err := systemTrashPaths()
	mustPreview(t, err)
	if _, err := os.Stat(target.files); !os.IsNotExist(err) {
		t.Fatal("preview created Trash")
	}
	for _, choice := range []string{"keep", ""} {
		keep, err := p.CreateWithOptions(ctx, IntentStartFresh, nil, PreviewOptions{WorkspaceFolders: choice})
		mustPreview(t, err)
		plan, err := p.validatedPlan(ctx, keep.ID)
		mustPreview(t, err)
		if plan.Evidence.WorkspaceTrash != nil || plan.Preview.WorkspaceFolders != nil || confirmedWorkspaceTrash(plan, view.ScopeDigest) {
			t.Fatal("keep gained trash authority")
		}
	}
	dir := filepath.Join(f.Paths().Workspaces, fixtureHQSlug)
	old := filepath.Join(f.Paths().Root, "swapped")
	mustPreview(t, os.Rename(dir, old))
	mustPreview(t, os.CopyFS(dir, os.DirFS(old)))
	if _, err := p.Validate(ctx, view.ID); !errors.Is(err, ErrScopeChanged) {
		t.Fatalf("replacement matched: %v", err)
	}
}

func stageTrash(t *testing.T, choice string) archiveFixture {
	t.Helper()
	f, o, p := trashFixture(t)
	ctx := t.Context()
	preview, err := p.CreateWithOptions(ctx, IntentStartFresh, nil, PreviewOptions{WorkspaceFolders: choice})
	mustPreview(t, err)
	lease, err := resetstate.Acquire(f.Paths().DataDir)
	mustPreview(t, err)
	t.Cleanup(func() { _ = lease.Close() })
	c := NewCoordinator(lease, p, &fixtureLifecycle{drain: func(context.Context) error { return errors.Join(o.Workspaces.Close(), o.Database.Close()) }})
	req := ExecuteRequest{PreviewID: preview.ID, RequestID: "review-workspaces", Confirmation: "RESET", ConfirmAgentsFolder: confirmedAgentsFolder(preview)}
	if choice == "trash" {
		if !slices.Equal(preview.WorkspaceFolders.Folders, []string{"albums", fixtureHQSlug}) {
			t.Fatalf("review = %+v", preview.WorkspaceFolders)
		}
		for _, value := range []string{"", strings.Repeat("0", 64)} {
			req.ConfirmWorkspaceTrash = value
			if _, err := c.Stage(ctx, req); !errors.Is(err, ErrWorkspaceTrashUnconfirmed) {
				t.Fatalf("missing/stale confirmation: %v", err)
			}
		}
		req.ConfirmWorkspaceTrash = preview.ScopeDigest
	}
	op, err := c.Stage(ctx, req)
	if err != nil || op.State != StateAwaitingRestart {
		t.Fatalf("stage: %v %v", err, op.Blockers)
	}
	if choice == "trash" {
		if err := RecoverBeforeStores(ctx, lease, RecoveryOptions{DataDir: lease.Path(), SecretStore: f.Secrets()}); !errors.Is(err, ErrRecoveryIncomplete) {
			t.Fatalf("same process recovery = %v", err)
		}
		j, err := c.load()
		mustPreview(t, err)
		j.Plan.Evidence.WorkspaceTrash.Folders[0].Slug = "unrelated"
		if _, err := encodeJournal(j); !errors.Is(err, ErrJournalInvalid) {
			t.Fatal("modified receipt validated")
		}
	}
	source := filepath.Join(f.Paths().Workspaces, fixtureHQSlug)
	if _, err := os.Stat(source); err != nil {
		t.Fatal("admission moved the folder")
	}
	mustPreview(t, lease.Close())
	return archiveFixture{Fixture: f, source: source, preview: preview, options: RecoveryOptions{DataDir: lease.Path(), SecretStore: f.Secrets()}}
}

func TestWorkspaceTrashRecoveryMovesOnlyReviewedFoldersAndResumes(t *testing.T) {
	for _, mode := range []string{"keep", "trash", "interrupt"} {
		t.Run(mode, func(t *testing.T) {
			choice := "trash"
			if mode == "keep" {
				choice = "keep"
			}
			f := stageTrash(t, choice)
			target, err := systemTrashPaths()
			mustPreview(t, err)
			if mode == "interrupt" {
				_, err := f.recover(t, archiveMoveHooks{afterMove: func() error { return errors.New("interrupted") }})
				if !errors.Is(err, ErrAdmissionUncertain) {
					t.Fatalf("interruption: %v", err)
				}
				if _, err := os.Stat(f.source); err != nil {
					t.Fatal("later folder moved after interruption")
				}
			}
			op, err := f.recover(t, archiveMoveHooks{})
			if err != nil || !op.VerifiedComplete() {
				t.Fatalf("recovery: %v, %v, %+v", err, op.Blockers, op.WorkspaceTrash)
			}
			path := func(slug string) string {
				if mode == "keep" {
					return filepath.Join(f.Paths().Workspaces, slug)
				}
				if _, err := os.Stat(filepath.Join(f.Paths().Workspaces, slug)); !os.IsNotExist(err) {
					t.Fatalf("%s still in workspace root", slug)
				}
				return filepath.Join(target.files, trashName(op.ID, slug))
			}
			if (op.WorkspaceTrash != nil) != (mode != "keep") || (op.WorkspaceTrash != nil && op.WorkspaceTrash.Count != 2) {
				t.Fatal("incorrect Trash result")
			}
			if data, err := os.ReadFile(filepath.Join(path(fixtureHQSlug), "keep.txt")); err != nil || string(data) != "old personal HQ content\n" {
				t.Fatalf("HQ contents: %v", err)
			}
			for _, file := range []string{filepath.Join(path("albums"), workspace.SubWorkspacesDir, "song", "workspace.json"), filepath.Join(f.Paths().Workspaces, "loose.txt"), filepath.Join(f.Paths().Workspaces, "fixture-project", "workspace.json")} {
				if _, err := os.Stat(file); err != nil {
					t.Fatal(err)
				}
			}
			if target.info != "" && mode != "keep" {
				if _, err := os.Stat(filepath.Join(target.info, trashName(op.ID, fixtureHQSlug)+".trashinfo")); err != nil {
					t.Fatal(err)
				}
			}
			f.AssertPreserved(t)
			op, err = f.recover(t, archiveMoveHooks{beforeMove: func() error { t.Fatal("replayed verified move"); return nil }})
			if err != nil || !op.VerifiedComplete() {
				t.Fatalf("relaunch: %v", err)
			}
		})
	}
}

func TestWorkspaceTrashRecoveryBlocksChangedSourceOrOccupiedDestination(t *testing.T) {
	for _, mode := range []string{"changed", "occupied", "symlink"} {
		t.Run(mode, func(t *testing.T) {
			f := stageTrash(t, "trash")
			target, err := systemTrashPaths()
			mustPreview(t, err)
			switch mode {
			case "changed":
				mustPreview(t, os.WriteFile(filepath.Join(f.source, "new.txt"), []byte("new"), 0o600))
			case "occupied":
				mustPreview(t, os.MkdirAll(filepath.Join(target.files, trashName(f.preview.OperationID, fixtureHQSlug)), 0o700))
			case "symlink":
				mustPreview(t, os.MkdirAll(filepath.Dir(target.files), 0o700))
				mustPreview(t, os.Symlink(f.Paths().Workspaces, target.files))
			}
			op, err := f.recover(t, archiveMoveHooks{})
			if !errors.Is(err, ErrRecoveryIncomplete) || op.VerifiedComplete() || op.State != StateBlocked || !allResultsPending(op.Results) || op.WorkspaceTrash.Outcome != OutcomeFailed {
				t.Fatalf("unsafe result: %v %+v", err, op.WorkspaceTrash)
			}
			for _, path := range []string{f.source, filepath.Join(f.Paths().Workspaces, "albums")} {
				if _, err := os.Stat(path); err != nil {
					t.Fatal(err)
				}
			}
			f.AssertPreserved(t)
		})
	}
}

func TestWorkspaceTrashPrimaryFolderNeedsLocalOwnershipAndRejectsOtherReferences(t *testing.T) {
	f, o, p := trashFixture(t)
	dir := seedTrashMember(t, o, "new-project", "", "workspace")
	ctx := t.Context()
	// The normal create endpoint records the owner locally and a primary
	// reference to the folder itself. Attachment preparation can lag creation.
	_, err := o.Database.ExecContext(ctx, `DELETE FROM continuity_attachments WHERE workspace_id='new-project'`)
	mustPreview(t, err)
	if slices.Contains(reviewTrash(t, p).WorkspaceFolders.Folders, "new-project") {
		t.Fatal("accepted a folder without proof of attachment or its own primary binding")
	}
	_, err = o.Database.ExecContext(ctx, `UPDATE workspaces SET shared_data='{"primary_directory_id":"self"}',
 directory_references_json=json_array(json_object('id','self','path',?)) WHERE id='new-project'`, dir)
	mustPreview(t, err)
	if !slices.Contains(reviewTrash(t, p).WorkspaceFolders.Folders, "new-project") {
		t.Fatal("refused the newly created primary folder")
	}
	_, err = o.Database.ExecContext(ctx, `UPDATE workspaces SET directory_references_json=json_array(json_object('id','another','path',?)) WHERE id='albums'`, dir)
	mustPreview(t, err)
	if slices.Contains(reviewTrash(t, p).WorkspaceFolders.Folders, "new-project") {
		t.Fatal("accepted another workspace's linked folder")
	}
	f.AssertPreserved(t)
}

func TestWorkspaceTrashReviewKeepsLinkedPluginAndUnverifiedProject(t *testing.T) {
	for _, kind := range []string{"linked plugin", "mismatched project", "additional reference"} {
		t.Run(kind, func(t *testing.T) {
			f, o, p := trashFixture(t)
			song := o.Workspaces.RegisteredFolderPaths()["song"]
			switch kind {
			case "linked plugin":
				records := f.SeedPlugins(t, resetfixture.PluginSeed{Name: "local", Version: "1"})
				path := filepath.Join(song, "files", "local-plugin")
				mustPreview(t, os.Rename(records[0].InstallDir, path))
				records[0].Source, records[0].InstallDir = path, path
				data, err := json.Marshal(records)
				mustPreview(t, err)
				mustPreview(t, os.WriteFile(f.PluginResetPaths().RegistryPath(), data, 0o600))
			case "mismatched project":
				ws, err := o.Workspaces.Get("song")
				mustPreview(t, err)
				ws.ProjectPath = "different"
				mustPreview(t, o.Workspaces.Save(ws))
			case "additional reference":
				_, err := o.Database.ExecContext(t.Context(), `UPDATE workspaces SET directory_references_json=json_insert(directory_references_json,'$[#]',json_object('id','linked','path',?)) WHERE id='song'`, filepath.Join(song, "files"))
				mustPreview(t, err)
			}
			if got := reviewTrash(t, p).WorkspaceFolders.Folders; !slices.Equal(got, []string{fixtureHQSlug}) {
				t.Fatalf("unsafe group included: %v", got)
			}
		})
	}
}

func TestWorkspaceTrashReviewRejectsReadOnlyParent(t *testing.T) {
	_, _, p := trashFixture(t)
	target, err := systemTrashPaths()
	mustPreview(t, err)
	mustPreview(t, os.MkdirAll(target.files, 0o700))
	original := reviewTrash(t, p)
	mustPreview(t, os.Chmod(target.files, 0o500))
	t.Cleanup(func() { _ = os.Chmod(target.files, 0o700) })
	if _, err := p.Validate(t.Context(), original.ID); !errors.Is(err, ErrScopeChanged) {
		t.Fatalf("write access changed: %v", err)
	}
	review := reviewTrash(t, p).WorkspaceFolders
	if len(review.Folders) > 0 || !strings.Contains(review.Notice, "unavailable") {
		t.Fatalf("read-only Trash offered: %+v", review)
	}
}

func TestWorkspaceTrashCancellationRequiresUnstartedMove(t *testing.T) {
	for _, started := range []bool{false, true} {
		name := "scope changed before policy"
		if started {
			name = "package appeared just before rename"
		}
		t.Run(name, func(t *testing.T) {
			f := stageTrash(t, "trash")
			ctx := t.Context()
			hooks := archiveMoveHooks{}
			first := filepath.Join(f.Paths().Workspaces, "albums")
			if started {
				hooks.beforeMove = func() error { return os.Mkdir(filepath.Join(first, "private.orivault"), 0o700) }
			} else {
				mustPreview(t, os.WriteFile(filepath.Join(f.source, "keep.txt"), []byte("changed"), 0o600))
			}
			op, err := f.recover(t, hooks)
			if !errors.Is(err, ErrRecoveryIncomplete) || op.State != StateBlocked || !allResultsPending(op.Results) {
				t.Fatalf("unexpected result: %v %v", err, op.Blockers)
			}
			if !started {
				op, err = f.recover(t, archiveMoveHooks{})
				if !errors.Is(err, ErrRecoveryIncomplete) || op.Revision != 3 {
					t.Fatalf("lost first-block proof: %v %+v", err, op.Blockers)
				}
			}
			for _, dir := range []string{first, f.source} {
				_, err := os.Stat(dir)
				mustPreview(t, err)
			}
			lease, err := resetstate.Acquire(f.Paths().DataDir)
			mustPreview(t, err)
			t.Cleanup(func() { _ = lease.Close() })
			verdict, err := EvaluateCancel(ctx, lease, f.options)
			mustPreview(t, err)
			if verdict.Eligible == started {
				t.Fatalf("cancel verdict: %+v", verdict)
			}
			if started {
				return
			}
			canceled, err := NewCoordinator(lease, nil, nil).Cancel(ctx, CancelRequest{OperationID: op.ID, Revision: op.Revision})
			mustPreview(t, err)
			if canceled.State != StateCanceled || canceled.WorkspaceTrash.Outcome != OutcomePending {
				t.Fatal("missing canceled receipt")
			}
			mustPreview(t, lease.Close())
			final, err := f.recover(t, archiveMoveHooks{})
			mustPreview(t, err)
			if final.State != StateCanceled {
				t.Fatal("replayed canceled reset")
			}
			if data, err := os.ReadFile(filepath.Join(f.source, "keep.txt")); err != nil || string(data) != "changed" {
				t.Fatal("lost the user's edit")
			}
			f.AssertPreserved(t)
		})
	}
}

func TestWorkspaceTrashRequiresExactRestoreInfo(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("requires no-follow file access")
	}
	target := trashPaths{info: t.TempDir()}
	when := time.Now()
	check := func(moved bool) error { return target.ensureInfo("albums", "/home/test/Albums & Songs", when, moved) }
	if check(true) == nil {
		t.Fatal("accepted a missing restore record")
	}
	mustPreview(t, check(false))
	mustPreview(t, check(true))
	mustPreview(t, os.WriteFile(filepath.Join(target.info, "albums.trashinfo"), []byte("changed"), 0o600))
	if check(true) == nil || check(false) == nil {
		t.Fatal("accepted or overwrote modified restore record")
	}
}

func TestWorkspaceTrashStopsIfLinuxRestoreInfoDisappears(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("FreeDesktop Trash only")
	}
	f := stageTrash(t, "trash")
	target, err := systemTrashPaths()
	mustPreview(t, err)
	op, err := f.recover(t, archiveMoveHooks{afterMove: func() error {
		return os.Remove(filepath.Join(target.info, trashName(f.preview.OperationID, "albums")+".trashinfo"))
	}})
	if !errors.Is(err, ErrRecoveryIncomplete) || op.State != StateBlocked || !allResultsPending(op.Results) {
		t.Fatalf("missing metadata: %v %v", err, op.Blockers)
	}
	_, err = os.Stat(f.source)
	mustPreview(t, err)
}
