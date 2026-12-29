package sessionhttp

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// The guide is the document. Use a small, reversible Markdown outline so
// edits can be reviewed without a hidden JSON copy or an extra model call.
// User and model text is always plain text, including image and HTML syntax.
const guideHeading = "# Base guide · "
const startHeading = "## Start with "
const guidePunctuation = "\\*_[\x60]<>#&~|"

func guideText(text string) string {
	var out strings.Builder
	for i, r := range text {
		if strings.ContainsRune(guidePunctuation, r) || i == 0 && (r == '-' || r == '+') {
			out.WriteByte('\\')
		}
		out.WriteRune(r)
	}
	return out.String()
}

func plainGuideText(text string) string {
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		if text[i] == '\\' && i+1 < len(text) && strings.ContainsRune(guidePunctuation+"-+", rune(text[i+1])) {
			i++
		}
		out.WriteByte(text[i])
	}
	return out.String()
}

func (g *projectGuide) markdown() []byte {
	var out strings.Builder
	fmt.Fprintf(&out, "%s%s\n\n", guideHeading, guideText(g.Name))
	if g.Overview != "" {
		fmt.Fprintf(&out, "%s\n\n", guideText(g.Overview))
	}
	out.WriteString("## Projects\n")
	for _, p := range g.Projects {
		fmt.Fprintf(&out, "\n### %s\n\n%s\n", guideText(p.Title), guideText(p.Description))
	}
	if g.Connections != "" {
		fmt.Fprintf(&out, "\n## How they connect\n\n%s\n", guideText(g.Connections))
	}
	if g.First != 0 {
		fmt.Fprintf(&out, "\n%s%s\n\n%s\n", startHeading, guideText(g.Projects[g.First-1].Title), guideText(g.Reason))
	}
	if g.Scope != "context" {
		out.WriteString("\n## Name in chat\n\n")
		switch g.Scope {
		case "all":
			out.WriteString("All listed projects.\n")
		case "ask":
			out.WriteString("Ask me which projects I mean.\n")
		case "one":
			fmt.Fprintf(&out, "Just %s.\n", guideText(g.Projects[g.Primary-1].Title))
		}
	}
	return []byte(out.String())
}

// Never silently discard unknown sections. A file that no longer fits this
// outline belongs to the owner and cannot be replaced by a manager refresh.
func parseGuideMarkdown(data []byte) *projectGuide {
	if !utf8.Valid(data) {
		return nil
	}
	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	next := func() string {
		for len(lines) > 0 {
			line := lines[0]
			lines = lines[1:]
			if line != "" {
				return line
			}
		}
		return ""
	}
	name, ok := strings.CutPrefix(next(), guideHeading)
	if !ok {
		return nil
	}
	g := &projectGuide{Name: plainGuideText(name), Scope: "context"}
	line := next()
	if line != "## Projects" {
		g.Overview = plainGuideText(line)
		line = next()
	}
	if line != "## Projects" {
		return nil
	}
	line = next()
	for strings.HasPrefix(line, "### ") {
		if len(g.Projects) >= maxLookHighlights {
			return nil
		}
		title := plainGuideText(strings.TrimPrefix(line, "### "))
		g.Projects = append(g.Projects, guideProject{Title: title, Description: plainGuideText(next())})
		line = next()
	}
	projectID := func(title string) int {
		for i, p := range g.Projects {
			if p.Title == plainGuideText(title) {
				return i + 1
			}
		}
		return 0
	}
	if line == "## How they connect" {
		g.Connections = plainGuideText(next())
		if g.Connections == "" {
			return nil
		}
		line = next()
	}
	if title, found := strings.CutPrefix(line, startHeading); found {
		g.First = projectID(title)
		g.Reason = plainGuideText(next())
		if g.First == 0 {
			return nil
		}
		line = next()
	}
	if line == "## Name in chat" {
		meaning := next()
		switch meaning {
		case "All listed projects.":
			g.Scope = "all"
		case "Ask me which projects I mean.":
			g.Scope = "ask"
		default:
			title, found := strings.CutPrefix(meaning, "Just ")
			if !found || !strings.HasSuffix(title, ".") {
				return nil
			}
			g.Scope, g.Primary = "one", projectID(strings.TrimSuffix(title, "."))
		}
		line = next()
	}
	if line != "" || !g.valid() {
		return nil
	}
	return g
}
