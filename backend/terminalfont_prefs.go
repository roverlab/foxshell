package backend

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// Terminal font preferences live with the other UI preferences in the native
// data directory's storage.json under foxshell.* keys, never in the encrypted
// sync files. This file provides the small read/write seam for that JSON map.
const uiPreferencesFile = "storage.json"

func uiPreferencesPath() (string, error) {
	if p := envPath("FOXSHELL_UI_PREFERENCES_FILE"); p != "" {
		return p, nil
	}
	base, err := configBaseDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, appStorageDirName, uiPreferencesFile), nil
}

func readUIPreferences() (map[string]string, error) {
	path, err := uiPreferencesPath()
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]string{}, nil
		}
		return nil, err
	}
	var values map[string]json.RawMessage
	if err := json.Unmarshal(raw, &values); err != nil {
		return map[string]string{}, nil
	}
	out := map[string]string{}
	for k, v := range values {
		var s string
		if err := json.Unmarshal(v, &s); err == nil {
			out[k] = s
		}
	}
	return out, nil
}

func localGetPreference(key string) (string, error) {
	values, err := readUIPreferences()
	if err != nil {
		return "", err
	}
	return values[strings.TrimSpace(key)], nil
}

func localSetPreference(key, value string) error {
	key = strings.TrimSpace(key)
	if key == "" {
		return nil
	}
	path, err := uiPreferencesPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	values, err := readUIPreferences()
	if err != nil {
		return err
	}
	values[key] = value
	raw, err := json.MarshalIndent(values, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o600)
}
