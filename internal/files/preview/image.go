package preview

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

var ErrImage = errors.New("unsupported image or dimensions")
var imageSlots = make(chan struct{}, 2)

func Image(ctx context.Context, source []byte, mark string) ([]byte, error) {
	limits, _, err := image.DecodeConfig(bytes.NewReader(source))
	if err != nil || limits.Width < 1 || limits.Height < 1 || limits.Width > 8192 ||
		limits.Height > 8192 || limits.Width*limits.Height > 12_000_000 {
		return nil, ErrImage
	}
	select {
	case imageSlots <- struct{}{}:
		defer func() { <-imageSlots }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	original, _, err := image.Decode(bytes.NewReader(source))
	if err != nil {
		return nil, ErrImage
	}
	width, height := limits.Width, limits.Height
	if max(width, height) > 1400 {
		longest := max(width, height)
		width, height = max(1, width*1400/longest), max(1, height*1400/longest)
	}
	canvasWidth, canvasHeight := width, height
	if mark != "" {
		canvasWidth, canvasHeight = max(width, 480), max(height, 150)
	}
	paper := image.NewRGBA(image.Rect(0, 0, canvasWidth, canvasHeight))
	draw.Draw(paper, paper.Bounds(), image.White, image.Point{}, draw.Src)
	target := image.Rect(0, 0, width, height).Add(image.Pt((canvasWidth-width)/2, (canvasHeight-height)/2))
	xdraw.BiLinear.Scale(paper, target, original, original.Bounds(), draw.Over, nil)
	if mark != "" && !Mark(paper, mark) {
		return nil, ErrImage
	}
	var output bytes.Buffer
	err = jpeg.Encode(&output, paper, &jpeg.Options{Quality: 83})
	return output.Bytes(), err
}
