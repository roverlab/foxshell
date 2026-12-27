package backend

import (
	"testing"

	"github.com/google/uuid"
)

func TestGeneratedProviderIDsAreUUIDs(t *testing.T) {
	if _, err := uuid.Parse(newUUID()); err != nil {
		t.Fatalf("newUUID() = %q, want a UUID: %v", newUUID(), err)
	}

	existing := uuid.NewString()
	got := normalizeAIConfig(AIConfig{Providers: []AIProvider{
		{Name: "missing"},
		{ID: existing, Name: "duplicate-one"},
		{ID: existing, Name: "duplicate-two"},
	}})
	if len(got.Providers) != 3 {
		t.Fatalf("providers = %d, want 3", len(got.Providers))
	}
	seen := map[string]bool{}
	for i, p := range got.Providers {
		if _, err := uuid.Parse(p.ID); err != nil {
			t.Fatalf("provider %d id = %q, want a UUID: %v", i, p.ID, err)
		}
		if seen[p.ID] {
			t.Fatalf("provider %d id %q is duplicated", i, p.ID)
		}
		seen[p.ID] = true
	}
	if got.Providers[1].ID != existing {
		t.Fatalf("first provider with the existing id was rewritten to %q", got.Providers[1].ID)
	}
}
