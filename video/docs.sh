#!/bin/zsh
# Turns the shots and the finished film into the files the README shows.
cd "${0:a:h}"; mkdir -p ../docs
for s in devices home-ar; do cwebp -quiet -q 86 -resize 1600 0 "public/$s.png" -o "../docs/$s.webp" & done
ffmpeg -v error -y -i public/phone-home.png -i public/phone-devices.png -i public/phone-device.png -filter_complex "[0]format=rgba,pad=iw+60:ih:0:0:black@0[a];[1]format=rgba,pad=iw+60:ih:0:0:black@0[b];[2]format=rgba[c];[a][b][c]hstack=3" -pix_fmt rgba out/phones.png && cwebp -quiet -q 86 -resize 1500 0 out/phones.png -o ../docs/phones.webp
wait
[[ -f out/bawaba.mp4 && $1 != images ]] || exit 0
ffmpeg -v error -y -i out/bawaba.mp4 -c:v libx264 -preset slow -crf 23 -pix_fmt yuv420p -movflags +faststart -an ../docs/film.mp4 &
frames=$(mktemp -d)
ffmpeg -v error -y -i out/bawaba.mp4 -vf "fps=20,scale=960:-1:flags=lanczos" "$frames/%04d.png"
img2webp -loop 0 -lossy -q 62 -m 4 -d 50 "$frames"/*.png -o ../docs/film.webp >/dev/null
wait; ls -la ../docs
