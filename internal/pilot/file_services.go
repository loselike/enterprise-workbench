package pilot

import (
	"context"
	"errors"
	"net"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/files/objectstore"
)

type FileServiceSettings struct {
	S3Endpoint, S3Bucket, S3AccessKey, S3SecretKey string
	OfficeURL, OfficeSourceURL, OfficeSecret       string
	TikaURL                                        string
}

type FileServices struct {
	bucket *objectstore.Bucket
	office *officeSettings
	tika   string
	slots  chan struct{}
}

func serviceURL(raw string, browser bool) (*url.URL, error) {
	value, err := url.Parse(raw)
	if err != nil || value.Hostname() == "" || value.User != nil || value.ForceQuery ||
		value.RawQuery != "" || value.Fragment != "" {
		return nil, errors.New("invalid file service address")
	}
	local := value.Hostname() == "localhost" || net.ParseIP(value.Hostname()).IsLoopback()
	if value.Scheme != "https" && (value.Scheme != "http" || (browser && !local)) {
		return nil, errors.New("the browser Office service requires HTTPS")
	}
	return value, nil
}

func NewFileServices(settings FileServiceSettings) (FileServices, error) {
	bucket, err := objectstore.New(settings.S3Endpoint, settings.S3Bucket, settings.S3AccessKey, settings.S3SecretKey)
	if err != nil {
		return FileServices{}, err
	}
	config := FileServices{bucket: bucket, slots: make(chan struct{}, 3)}
	if settings.TikaURL != "" {
		root, err := serviceURL(settings.TikaURL, false)
		if err != nil {
			return FileServices{}, err
		}
		config.tika = root.JoinPath("tika").String()
	}
	if settings.OfficeURL == "" && settings.OfficeSourceURL == "" && settings.OfficeSecret == "" {
		return config, nil
	}
	editor, err := serviceURL(settings.OfficeURL, true)
	if err != nil {
		return FileServices{}, err
	}
	source, err := serviceURL(settings.OfficeSourceURL, false)
	if err != nil {
		return FileServices{}, err
	}
	if len(settings.OfficeSecret) < 32 {
		return FileServices{}, errors.New("set an ONLYOFFICE JWT secret of at least 32 bytes")
	}
	config.office = &officeSettings{editor: editor, source: source, secret: []byte(settings.OfficeSecret)}
	return config, nil
}

func (f FileServices) StartMaintenance(ctx context.Context, db *pgxpool.Pool) {
	service{db: db, filesConfig: f}.runFileMaintenance(ctx)
}

func (f FileServices) contentPolicy() string {
	policy := "default-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
	if f.office != nil {
		origin := f.office.editor.Scheme + "://" + f.office.editor.Host
		policy += "; script-src 'self' " + origin + "; frame-src " + origin
	}
	return strings.TrimSpace(policy)
}
