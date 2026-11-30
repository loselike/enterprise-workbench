package pilot

import (
	"context"
	"errors"
	"io"
	"net"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/files/objectstore"
)

type FileServiceSettings struct {
	S3Endpoint, S3Bucket, S3AccessKey, S3SecretKey string
	OfficeURL, OfficeSourceURL, OfficeSecret       string
	OfficeConverterURL                             string
	TikaURL, MountedDirectory                      string
	DepartmentFileQuota, DepartmentChatQuota       string
}

type FileServices struct {
	bucket              *objectstore.Bucket
	mounted             *objectstore.Mounted
	office              *officeSettings
	tika                string
	bundleDirectory     string
	slots               chan struct{}
	departmentFileBytes int64
	departmentChatBytes int64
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
	fileQuota, err := quotaSetting(settings.DepartmentFileQuota, "WB_DEPARTMENT_FILE_QUOTA_BYTES", defaultDepartmentFileBytes)
	if err != nil {
		return FileServices{}, err
	}
	chatQuota, err := quotaSetting(settings.DepartmentChatQuota, "WB_DEPARTMENT_CHAT_QUOTA_BYTES", defaultDepartmentChatBytes)
	if err != nil {
		return FileServices{}, err
	}
	bucket, err := objectstore.New(settings.S3Endpoint, settings.S3Bucket, settings.S3AccessKey, settings.S3SecretKey)
	if err != nil {
		return FileServices{}, err
	}
	mounted, err := objectstore.NewMounted(settings.MountedDirectory)
	if err != nil {
		return FileServices{}, err
	}
	config := FileServices{bucket: bucket, mounted: mounted, slots: make(chan struct{}, 3), bundleDirectory: settings.MountedDirectory,
		departmentFileBytes: fileQuota, departmentChatBytes: chatQuota}
	if settings.TikaURL != "" {
		root, err := serviceURL(settings.TikaURL, false)
		if err != nil {
			return FileServices{}, err
		}
		config.tika = root.JoinPath("tika").String()
	}
	if settings.OfficeURL == "" && settings.OfficeSourceURL == "" && settings.OfficeSecret == "" && settings.OfficeConverterURL == "" {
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
	if settings.OfficeConverterURL != "" {
		converter, err := serviceURL(settings.OfficeConverterURL, false)
		if err != nil {
			return FileServices{}, err
		}
		config.office.converter = converter
		config.office.firstPageSlots = make(chan struct{}, 2)
	}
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

type fileObjectStore interface {
	Put(context.Context, string, io.Reader, int64) error
	Open(context.Context, string, int64) (io.ReadCloser, error)
	Delete(context.Context, string) error
}

func (f FileServices) objectStore(key string) fileObjectStore {
	if strings.HasPrefix(key, objectstore.MountedPrefix) {
		if f.mounted != nil {
			return f.mounted
		}
	} else if f.bucket != nil {
		return f.bucket
	}
	return nil
}

func (f FileServices) newObjectKey() string {
	key := newUUID().String()
	if f.mounted != nil {
		return objectstore.MountedPrefix + key
	}
	return key
}
