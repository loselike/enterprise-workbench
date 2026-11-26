package objectstore

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awshttp "github.com/aws/aws-sdk-go-v2/aws/transport/http"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/s3/transfermanager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type Bucket struct {
	name   string
	client *s3.Client
	upload *transfermanager.Client
}

func New(endpoint, bucket, accessKey, secretKey string) (*Bucket, error) {
	if endpoint == "" && bucket == "" && accessKey == "" && secretKey == "" {
		return nil, nil
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" ||
		strings.Trim(parsed.Path, "/") != "" || bucket == "" || accessKey == "" || secretKey == "" {
		return nil, errors.New("set the S3 endpoint, bucket and credentials for file storage")
	}
	client := s3.New(s3.Options{
		BaseEndpoint: aws.String(endpoint), UsePathStyle: true, Region: "us-east-1",
		Credentials:                credentials.NewStaticCredentialsProvider(accessKey, secretKey, ""),
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		HTTPClient:                 awshttp.NewBuildableClient().WithTransportOptions(func(transport *http.Transport) { transport.Proxy = nil }),
	})
	upload := transfermanager.New(client, func(options *transfermanager.Options) {
		options.PartSizeBytes = 8 << 20
		options.Concurrency = 1
		options.FailTimeout = 8 * time.Second
	})
	return &Bucket{name: bucket, client: client, upload: upload}, nil
}

func (b *Bucket) Put(ctx context.Context, key string, body io.Reader, size int64) error {
	_, err := b.upload.UploadObject(ctx, &transfermanager.UploadObjectInput{
		Bucket: aws.String(b.name), Key: aws.String(key), Body: body, ContentLength: aws.Int64(size),
	})
	return err
}

func (b *Bucket) Open(ctx context.Context, key string, size int64) (io.ReadCloser, error) {
	out, err := b.client.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(b.name), Key: aws.String(key)})
	if err != nil {
		return nil, err
	}
	if out.ContentLength == nil || *out.ContentLength != size {
		out.Body.Close()
		return nil, errors.New("stored file size does not match")
	}
	return out.Body, nil
}

func (b *Bucket) Delete(ctx context.Context, key string) error {
	_, err := b.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(b.name), Key: aws.String(key)})
	return err
}
