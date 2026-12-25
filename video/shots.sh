#!/bin/zsh
# Pictures of the app in demo mode. Needs `pnpm build && pnpm vite preview --port 4470` running in the repo root.
cd "${0:a:h}"
curl -sfo /dev/null http://localhost:4470/ || { echo "start the preview first"; exit 1; }
npx remotion bundle src/index.ts --out-dir out/bundle --log=error 2>&1 | grep -v "^npm notice"
shot() { npx remotion still out/bundle Shot "public/$1.png" --scale=2 --props="{\"url\":\"http://localhost:4470/?demo&bare&fast&theme=$2&lang=$3#/$4\",\"w\":$5,\"h\":$6}" --log=error 2>&1 | grep -v "^npm notice"; [ -s "public/$1.png" ] || echo "failed: $1"; }
shot home dark en home 1440 900 &
shot devices dark en devices 1440 900 &
shot assistant dark en assistant 1440 900 &
shot dns dark en dns 1440 900 &
wait
shot home-ar light ar home 1440 900 &
shot tools light en tools 1440 900 &
shot phone-home dark en home 390 844 &
shot phone-devices light ar devices 390 844 &
shot phone-device dark en devices/00:00:5E:00:53:15 390 844 &
wait
