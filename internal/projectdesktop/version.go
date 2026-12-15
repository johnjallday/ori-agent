package projectdesktop

import (
	"encoding/xml"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// appVersion is the leading dotted number of an app's version ("11.3.43 (…)"
// is 11, 3, 43). Nil when it cannot be read.
type appVersion []int

// newerThan orders versions number by number (12.10 is newer than 12.9; a
// missing number is 0). A readable version is newer than an unreadable one.
func (v appVersion) newerThan(other appVersion) bool {
	if v == nil || other == nil {
		return v != nil && other == nil
	}
	for i := 0; i < len(v) || i < len(other); i++ {
		a, b := 0, 0
		if i < len(v) {
			a = v[i]
		}
		if i < len(other) {
			b = other[i]
		}
		if a != b {
			return a > b
		}
	}
	return false
}

func parseAppVersion(text string) appVersion {
	text = strings.TrimSpace(text)
	end := 0
	for end < len(text) && (text[end] == '.' || (text[end] >= '0' && text[end] <= '9')) {
		end++
	}
	var v appVersion
	for _, part := range strings.Split(strings.Trim(text[:end], "."), ".") {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 || len(v) == 8 {
			return nil
		}
		v = append(v, n)
	}
	return v
}

// maxInfoPlist bounds the one file read from inside an app folder.
const maxInfoPlist = 1 << 20

// readAppVersion reads the version from a copy's Contents/Info.plist: the
// file the program check covers. Only a regular XML property list is read
// (a link, a binary list or anything over 1 MiB gives nil); the short version
// string is preferred, then the bundle version.
func readAppVersion(bundle string) appVersion {
	path := filepath.Join(bundle, "Contents", "Info.plist")
	info, err := os.Lstat(path) // #nosec G304 G703 -- inside an app folder found in a configured Applications directory; never a request's path.
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxInfoPlist {
		return nil
	}
	file, err := os.Open(path) // #nosec G304 G703 -- the regular file just checked above.
	if err != nil {
		return nil
	}
	defer func() { _ = file.Close() }()
	values, err := plistStrings(io.LimitReader(file, maxInfoPlist), "CFBundleShortVersionString", "CFBundleVersion")
	if err != nil {
		return nil
	}
	if v := parseAppVersion(values["CFBundleShortVersionString"]); v != nil {
		return v
	}
	return parseAppVersion(values["CFBundleVersion"])
}

var errNotPlist = errors.New("not an XML property list")

// plistStrings reads the string values of the named keys in an XML property
// list's top-level dictionary. Nested dictionaries are skipped.
func plistStrings(r io.Reader, keys ...string) (map[string]string, error) {
	decoder := xml.NewDecoder(r)
	decoder.Strict = true
	values := map[string]string{}
	depth, inTop, pending := 0, false, ""
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			if !inTop && len(values) == 0 {
				return nil, errNotPlist
			}
			return values, nil
		}
		if err != nil {
			return nil, err
		}
		switch t := token.(type) {
		case xml.StartElement:
			depth++
			switch {
			case depth == 1 && t.Name.Local != "plist":
				return nil, errNotPlist
			case depth == 2 && t.Name.Local == "dict":
				inTop = true
			case depth == 3 && inTop && t.Name.Local == "key":
				var key string
				if err := decoder.DecodeElement(&key, &t); err != nil {
					return nil, err
				}
				depth--
				pending = ""
				for _, wanted := range keys {
					if key == wanted {
						pending = key
					}
				}
			case depth == 3 && inTop && pending != "":
				if t.Name.Local == "string" {
					var value string
					if err := decoder.DecodeElement(&value, &t); err != nil {
						return nil, err
					}
					depth--
					values[pending] = value
				}
				pending = ""
			}
		case xml.EndElement:
			depth--
		}
	}
}
