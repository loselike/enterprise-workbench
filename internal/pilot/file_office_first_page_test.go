package pilot

import (
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/golang-jwt/jwt/v5"
)

func TestOfficeFirstPageConversion(t *testing.T) {
	var jpegData bytes.Buffer
	if err := jpeg.Encode(&jpegData, image.NewRGBA(image.Rect(0, 0, 20, 20)), nil); err != nil {
		t.Fatal(err)
	}
	signedKey := []byte("local-test-signature-key-at-least-32-bytes")
	var upstream string
	const asset = "/cache/files/conversion/output.jpg"
	mux := http.NewServeMux()
	mux.HandleFunc("POST /converter", func(w http.ResponseWriter, r *http.Request) {
		defer r.Body.Close()
		var input map[string]string
		if json.NewDecoder(r.Body).Decode(&input) != nil {
			t.Error("invalid converter request")
			http.Error(w, "invalid request", 400)
			return
		}
		token, err := jwt.Parse(input["token"], func(*jwt.Token) (any, error) { return signedKey, nil },
			jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired())
		if err != nil {
			t.Error("missing valid converter token")
			http.Error(w, "invalid token", 401)
			return
		}
		claims := token.Claims.(jwt.MapClaims)
		thumbnail, ok := claims["thumbnail"].(map[string]any)
		if claims["url"] != "http://app:8081/office-source/synthetic-ticket" || claims["outputtype"] != "jpg" ||
			claims["key"] != r.URL.Query().Get("shardkey") || claims["filetype"] != "docx" || !ok || thumbnail["first"] != true {
			t.Error("unexpected converter claims")
			http.Error(w, "invalid claims", 400)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"endConvert": true, "fileUrl": upstream + asset + "?md5=test"})
	})
	mux.HandleFunc("GET "+asset, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(jpegData.Bytes()) })
	mux.HandleFunc("GET /cache/files/conversion/redirect.jpg", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, asset, http.StatusFound)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	upstream = server.URL
	converter, _ := url.Parse(upstream)
	source, _ := url.Parse("http://app:8081")
	office := officeSettings{converter: converter, source: source, secret: signedKey}
	result, err := office.renderFirstPage(t.Context(), "docx", "synthetic-ticket", "converter-key")
	if err != nil || !bytes.Equal(jpegData.Bytes(), result) {
		t.Fatalf("did not receive authorized first page: %v", err)
	}
	for _, raw := range []string{
		"https://example.invalid" + asset,
		upstream + "/office-source/private.jpg",
		upstream + "/cache/files/conversion/redirect.jpg",
		upstream + "/cache/files/../../office-source/private.jpg",
	} {
		if _, err := office.readOfficeFirstPageImage(t.Context(), raw); err == nil {
			t.Errorf("unexpectedly accepted %s", raw)
		}
	}
}
