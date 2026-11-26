package identity

import (
	"bytes"
	"crypto/rand"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
	"math/big"

	"golang.org/x/image/font"
	"golang.org/x/image/font/basicfont"
	"golang.org/x/image/math/fixed"
)

func Captcha() (string, []byte, error) {
	value, err := rand.Int(rand.Reader, big.NewInt(10000))
	if err != nil {
		return "", nil, err
	}
	answer := fmt.Sprintf("%04d", value.Int64())
	var offsets [9]byte
	if _, err := rand.Read(offsets[:]); err != nil {
		return "", nil, err
	}

	canvas := image.NewRGBA(image.Rect(0, 0, 144, 52))
	draw.Draw(canvas, canvas.Bounds(), image.NewUniform(color.RGBA{243, 247, 253, 255}), image.Point{}, draw.Src)
	for x := 8; x < 136; x++ {
		y := 27 + int(6*math.Sin(float64(x)/14+float64(offsets[8])))
		canvas.SetRGBA(x, y, color.RGBA{166, 189, 233, 255})
		canvas.SetRGBA(x, y+1, color.RGBA{166, 189, 233, 255})
	}

	for i, digit := range answer {
		glyph := image.NewAlpha(image.Rect(0, 0, 9, 15))
		drawer := font.Drawer{Dst: glyph, Src: image.White, Face: basicfont.Face7x13, Dot: fixed.P(0, 12)}
		drawer.DrawString(string(digit))
		offset := int(offsets[2*i])%7 - 3
		slant := (float64(int(offsets[2*i+1])%7) - 3) / 25
		for y := 0; y < 45; y++ {
			for x := 0; x < 27; x++ {
				if glyph.AlphaAt(x/3, y/3).A != 0 {
					left := 15 + 31*i + x + int(math.Round(float64(y-20)*slant))
					canvas.SetRGBA(left, 4+y+offset, color.RGBA{21, 39, 70, 255})
				}
			}
		}
	}

	var output bytes.Buffer
	err = png.Encode(&output, canvas)
	return answer, output.Bytes(), err
}
