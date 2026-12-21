package database

import "testing"

func TestMigration120ResumesAfterAddingFirstLook(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, &Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version>=120`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
}
