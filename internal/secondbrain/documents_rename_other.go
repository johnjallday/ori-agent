//go:build !darwin && !linux

package secondbrain

import "os"

const canExchangeCapture = false

func exchangeCapture(*os.File, string, string) error { return ErrOutsideOwnedFolders }

func publishNewProject(*os.File, string, string) error { return ErrOutsideOwnedFolders }
