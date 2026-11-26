package identity

import (
	"strings"
	"testing"
)

func TestPasswordPolicy(t *testing.T) {
	for _, tc := range []struct {
		name, password string
		want           bool
	}{
		{"eight with letters digits symbols", "abc123!x", true},
		{"uppercase lowercase and numbers", "Abcd1234", true},
		{"uppercase numbers and symbols", "ABCD123!", true},
		{"case and punctuation", "AbCdEf!x", true},
		{"seven characters", "abCd12!", false},
		{"two classes", "abc12345", false},
		{"space is not a symbol", "abc 1234", false},
		{"unicode counts characters", "Éé1!中", false},
		{"maximum length", "A1!" + strings.Repeat("a", 125), true},
		{"over maximum", "A1!" + strings.Repeat("a", 126), false},
		{"invalid UTF-8", "Abcd123!\xff", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := validPassword(tc.password); got != tc.want {
				t.Errorf("validPassword = %t, want %t", got, tc.want)
			}
		})
	}
}
