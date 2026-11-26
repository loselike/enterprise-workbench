package identity

import (
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
	"golang.org/x/text/unicode/norm"
)

const SaltSize = 16

type Password struct {
	Salt   []byte
	Digest []byte
}

func Username(value string) string {
	if len(value) > 256 || !utf8.ValidString(value) {
		return ""
	}
	value = strings.ToLower(norm.NFKC.String(strings.TrimSpace(value)))
	if count := utf8.RuneCountInString(value); count < 2 || count > 64 {
		return ""
	}
	for _, ch := range value {
		if !unicode.IsLetter(ch) && !unicode.IsNumber(ch) && !strings.ContainsRune("._-@", ch) {
			return ""
		}
	}
	return value
}

func HashPassword(value string) (Password, error) {
	if count := utf8.RuneCountInString(value); count < 15 || count > 128 || !utf8.ValidString(value) {
		return Password{}, errors.New("密码须为 15 至 128 个字符")
	}
	salt := make([]byte, SaltSize)
	if _, err := rand.Read(salt); err != nil {
		return Password{}, err
	}
	return Password{Salt: salt, Digest: derive(value, salt)}, nil
}

func CheckPassword(value string, record Password) bool {
	if len(record.Salt) != SaltSize || len(record.Digest) != 32 {
		return false
	}
	digest := derive(value, record.Salt)
	return subtle.ConstantTimeCompare(digest, record.Digest) == 1
}

func derive(value string, salt []byte) []byte {
	return argon2.IDKey([]byte(value), salt, 2, 32*1024, 1, 32)
}
