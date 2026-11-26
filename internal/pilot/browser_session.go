package pilot

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"net"
	"net/http"
	"time"
)

const (
	browserSessionCookie = "__Secure-workbench-session"
	browserSessionTTL    = 30 * 24 * time.Hour
)

func newBrowserSession() (string, []byte, error) {
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return "", nil, err
	}
	digest := sha256.Sum256(secret[:])
	return base64.RawURLEncoding.EncodeToString(secret[:]), digest[:], nil
}

func browserSessionHash(req *http.Request) []byte {
	cookie, err := req.Cookie(browserSessionCookie)
	if err != nil || len(cookie.Value) != base64.RawURLEncoding.EncodedLen(32) {
		return nil
	}
	secret, err := base64.RawURLEncoding.Strict().DecodeString(cookie.Value)
	if err != nil {
		return nil
	}
	digest := sha256.Sum256(secret)
	return digest[:]
}

func writeBrowserSession(w http.ResponseWriter, secret string, expires time.Time, maxAge int) {
	// The browser derives the API path from the external URL, including any reverse-proxy prefix.
	http.SetCookie(w, &http.Cookie{
		Name: browserSessionCookie, Value: secret, Expires: expires, MaxAge: maxAge,
		Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode,
	})
}

func sameOriginWrite(req *http.Request) bool {
	site := req.Header.Get("Sec-Fetch-Site")
	if site != "" && site != "same-origin" {
		return false
	}
	origin := req.Header.Get("Origin")
	if origin == "" {
		return site == "same-origin"
	}
	if origin == "https://"+req.Host {
		return true
	}
	host := req.Host
	if hostname, _, err := net.SplitHostPort(host); err == nil {
		host = hostname
	}
	return (host == "localhost" || net.ParseIP(host).IsLoopback()) && origin == "http://"+req.Host
}
