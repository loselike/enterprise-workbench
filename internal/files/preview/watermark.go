package preview

import (
	"image"
	"image/color"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gomedium"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
)

var watermarkFont, _ = opentype.Parse(gomedium.TTF)

func Mark(paper *image.RGBA, mark string) bool {
	width, height := paper.Bounds().Dx(), paper.Bounds().Dy()
	size := float64(max(7, min(24, width/32)))
	face, err := opentype.NewFace(watermarkFont, &opentype.FaceOptions{Size: size, DPI: 72})
	if err != nil {
		return false
	}
	defer face.Close()
	d := font.Drawer{Dst: paper, Src: image.NewUniform(color.NRGBA{R: 56, G: 81, B: 126, A: 132}), Face: face}
	textWidth := d.MeasureString(mark).Ceil()
	if width-textWidth < 8 || height < 29 {
		return false
	}
	for y := max(22, height/7); y < height-6; y += max(24, height/4) {
		for x := max(4, (width-textWidth)/3); x < width-textWidth+6; x += textWidth + 60 {
			d.Dot = fixed.P(x, y)
			d.DrawString(mark)
		}
	}
	return true
}
