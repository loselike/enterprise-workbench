// Package pdfdoc renders PDFs inside an embedded PDFium WebAssembly runtime.
package pdfdoc

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"strconv"
	"sync"

	"github.com/go-pdf/fpdf"
	pdfium "github.com/klippa-app/go-pdfium"
	"github.com/klippa-app/go-pdfium/references"
	"github.com/klippa-app/go-pdfium/requests"
	"github.com/klippa-app/go-pdfium/webassembly"
	"github.com/tetratelabs/wazero"
	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gomedium"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
)

const MaxPages = 40

var ErrDocument = errors.New("cannot read PDF, or PDF exceeds page limit")

type Engine struct {
	once sync.Once
	pool pdfium.Pool
	err  error
}

type document struct {
	pdf   pdfium.Pdfium
	ref   references.FPDF_DOCUMENT
	pages int
}

func (e *Engine) open(ctx context.Context, source []byte) (document, error) {
	if !bytes.HasPrefix(source, []byte("%PDF-")) {
		return document{}, ErrDocument
	}
	e.once.Do(func() {
		e.pool, e.err = webassembly.Init(webassembly.Config{
			MaxIdle: 1, MaxTotal: 2,
			RuntimeConfig: wazero.NewRuntimeConfig().WithMemoryLimitPages(2048),
		})
	})
	if e.err != nil {
		return document{}, e.err
	}
	pdf, err := e.pool.GetInstanceWithContext(ctx)
	if err != nil {
		return document{}, err
	}
	file, err := pdf.OpenDocument(&requests.OpenDocument{File: &source})
	if err != nil {
		_ = pdf.Close()
		return document{}, ErrDocument
	}
	doc := document{pdf: pdf, ref: file.Document}
	count, err := pdf.FPDF_GetPageCount(&requests.FPDF_GetPageCount{Document: doc.ref})
	if err != nil || count.PageCount < 1 || count.PageCount > MaxPages {
		doc.close()
		return document{}, ErrDocument
	}
	doc.pages = count.PageCount
	return doc, nil
}

func (doc document) close() {
	_, _ = doc.pdf.FPDF_CloseDocument(&requests.FPDF_CloseDocument{Document: doc.ref})
	_ = doc.pdf.Close()
}

func (e *Engine) Info(ctx context.Context, source []byte) (int, error) {
	doc, err := e.open(ctx, source)
	if err != nil {
		return 0, err
	}
	defer doc.close()
	return doc.pages, nil
}

func (e *Engine) Page(ctx context.Context, source []byte, page, width int, mark string) ([]byte, error) {
	doc, err := e.open(ctx, source)
	if err != nil {
		return nil, err
	}
	defer doc.close()
	data, _, _, err := doc.render(ctx, page, width, mark)
	return data, err
}

func (e *Engine) Export(ctx context.Context, source []byte, mark string) ([]byte, error) {
	doc, err := e.open(ctx, source)
	if err != nil {
		return nil, err
	}
	defer doc.close()
	out := fpdf.New("P", "pt", "A4", "")
	out.SetAutoPageBreak(false, 0)
	options := fpdf.ImageOptions{ImageType: "JPG"}
	total := 0
	for page := 1; page <= doc.pages; page++ {
		data, w, h, err := doc.render(ctx, page, 1400, mark)
		if err != nil {
			return nil, err
		}
		total += len(data)
		if total > 32<<20 {
			return nil, ErrDocument
		}
		out.AddPageFormat("P", fpdf.SizeType{Wd: w, Ht: h})
		key := strconv.Itoa(page)
		out.RegisterImageOptionsReader(key, options, bytes.NewReader(data))
		out.ImageOptions(key, 0, 0, w, h, false, options, 0, "")
	}
	var output bytes.Buffer
	if err := out.Output(&output); err != nil {
		return nil, fmt.Errorf("encode rendered PDF: %w", err)
	}
	return output.Bytes(), nil
}

func (doc document) render(ctx context.Context, page, width int, mark string) ([]byte, float64, float64, error) {
	if err := ctx.Err(); err != nil {
		return nil, 0, 0, err
	}
	if page < 1 || page > doc.pages {
		return nil, 0, 0, ErrDocument
	}
	result, err := doc.pdf.RenderPageInPixels(&requests.RenderPageInPixels{
		Page:  requests.Page{ByIndex: &requests.PageByIndex{Document: doc.ref, Index: page - 1}},
		Width: width, Height: width * 3 / 2,
	})
	if err != nil {
		return nil, 0, 0, ErrDocument
	}
	defer result.Cleanup()
	original := result.Result.Image
	bounds := original.Bounds()
	paper := image.NewRGBA(bounds)
	draw.Draw(paper, bounds, image.White, image.Point{}, draw.Src)
	draw.Draw(paper, bounds, original, bounds.Min, draw.Over)
	if mark != "" {
		watermark(paper, mark)
	}
	var output bytes.Buffer
	err = jpeg.Encode(&output, paper, &jpeg.Options{Quality: 83})
	ratio := result.Result.PointToPixelRatio
	return output.Bytes(), float64(bounds.Dx()) / ratio, float64(bounds.Dy()) / ratio, err
}

var watermarkFont, _ = opentype.Parse(gomedium.TTF)

func watermark(paper *image.RGBA, mark string) {
	width, height := paper.Bounds().Dx(), paper.Bounds().Dy()
	size := float64(max(7, min(24, width/32)))
	face, err := opentype.NewFace(watermarkFont, &opentype.FaceOptions{Size: size, DPI: 72})
	if err != nil {
		return
	}
	defer face.Close()
	d := font.Drawer{Dst: paper, Src: image.NewUniform(color.NRGBA{R: 56, G: 81, B: 126, A: 132}), Face: face}
	textWidth := d.MeasureString(mark).Ceil()
	for y := max(22, height/7); y < height-6; y += max(24, height/4) {
		for x := max(4, (width-textWidth)/3); x < width-textWidth+6; x += textWidth + 60 {
			d.Dot = fixed.P(x, y)
			d.DrawString(mark)
		}
	}
}
