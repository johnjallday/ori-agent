//go:build !darwin && !linux

package chromefolder

import "errors"

func exchange(string, string) error {
	return errors.New("replacing the extension's folder needs a Mac")
}
