package pilot

import "testing"

func TestPageRecoveryRate(t *testing.T) {
	for _, test := range []struct {
		recovered, principal int64
		expected             string
	}{
		{recovered: 200, principal: 3000, expected: "6.67%"},
		{recovered: 1, principal: 320, expected: "0.31%"},
		{recovered: 1, principal: 32, expected: "3.13%"},
		{recovered: 0, principal: 100, expected: "0.00%"},
	} {
		actual := pageRecoveryRate(test.recovered, test.principal)
		if actual == nil || *actual != test.expected {
			t.Errorf("expected %s for %d / %d, got %v", test.expected, test.recovered, test.principal, actual)
		}
	}
	if rate := pageRecoveryRate(100, 0); rate != nil {
		t.Error("an empty denominator should not produce a percentage")
	}
}
