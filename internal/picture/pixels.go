package picture

import (
	"image"
	"image/draw"
)

// shrink lays img on white and scales it down so its longest side is at most
// edge. Each output pixel is the average of the area it covers. It works a row
// at a time, so a large picture is never held a second time.
func shrink(img image.Image, edge int) *image.RGBA {
	b := img.Bounds()
	sw, sh := b.Dx(), b.Dy()
	dw, dh := sw, sh
	if long := max(sw, sh); long > edge {
		dw = max(1, (sw*edge+long/2)/long)
		dh = max(1, (sh*edge+long/2)/long)
	}
	out := image.NewRGBA(image.Rect(0, 0, dw, dh))
	if dw == sw && dh == sh {
		draw.Draw(out, out.Bounds(), image.White, image.Point{}, draw.Src)
		draw.Draw(out, out.Bounds(), img, b.Min, draw.Over)
		return out
	}

	row := image.NewRGBA(image.Rect(0, 0, sw, 1))
	line := make([]float32, dw*3) // one source row, scaled across
	sum := make([]float32, dw*3)  // the output row being filled
	fx, fy := float64(dw)/float64(sw), float64(dh)/float64(sh)
	y := 0
	flush := func() {
		for x := range dw {
			p := out.Pix[y*out.Stride+x*4:]
			for c := range 3 {
				p[c] = uint8(min(sum[x*3+c]+0.5, 255))
			}
			p[3] = 255
		}
		clear(sum)
		y++
	}
	for sy := range sh {
		draw.Draw(row, row.Bounds(), image.White, image.Point{}, draw.Src)
		draw.Draw(row, row.Bounds(), img, image.Pt(b.Min.X, b.Min.Y+sy), draw.Over)
		clear(line)
		for sx := range sw {
			x, here, next := split(sx, fx, dw)
			for c := range 3 {
				v := float32(row.Pix[sx*4+c])
				line[x*3+c] += v * here
				if next > 0 {
					line[(x+1)*3+c] += v * next
				}
			}
		}
		at, here, next := split(sy, fy, dh)
		if at > y {
			flush()
		}
		for i, v := range line {
			sum[i] += v * here
		}
		if next > 0 {
			flush()
			for i, v := range line {
				sum[i] += v * next
			}
		}
	}
	if y < dh {
		flush()
	}
	return out
}

// split says which output cell source cell i falls in when n cells are filled
// at f (below 1) cells a step, and how much of it goes there and to the next.
func split(i int, f float64, n int) (cell int, here, next float32) {
	from, to := float64(i)*f, float64(i+1)*f
	cell = min(int(from), n-1)
	if edge := float64(cell + 1); to > edge && cell+1 < n {
		return cell, float32(edge - from), float32(to - edge)
	}
	return cell, float32(to - from), 0
}

// upright applies an Exif orientation, 1 to 8.
func upright(src *image.RGBA, turn int) *image.RGBA {
	if turn < 2 || turn > 8 {
		return src
	}
	w, h := src.Rect.Dx(), src.Rect.Dy()
	dw, dh := w, h
	if turn >= 5 {
		dw, dh = h, w
	}
	out := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := range h {
		for x := range w {
			var dx, dy int
			switch turn {
			case 2: // mirrored
				dx, dy = w-1-x, y
			case 3: // upside down
				dx, dy = w-1-x, h-1-y
			case 4: // upside down, mirrored
				dx, dy = x, h-1-y
			case 5: // on its side, mirrored
				dx, dy = y, x
			case 6: // needs a quarter turn clockwise
				dx, dy = h-1-y, x
			case 7: // on its other side, mirrored
				dx, dy = h-1-y, w-1-x
			case 8: // needs a quarter turn anticlockwise
				dx, dy = y, w-1-x
			}
			copy(out.Pix[dy*out.Stride+dx*4:][:4], src.Pix[y*src.Stride+x*4:][:4])
		}
	}
	return out
}
