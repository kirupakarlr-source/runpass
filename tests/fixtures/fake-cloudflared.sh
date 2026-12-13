#!/bin/sh
# Stand-in for cloudflared in tests: prints what cloudflared prints, then waits.
#  quick tunnel:      cloudflared tunnel --no-autoupdate --url …      → a random-looking trycloudflare.com address
#  permanent tunnel:  cloudflared tunnel --no-autoupdate run --url …  (token in TUNNEL_TOKEN) → "Registered tunnel connection"
case " $* " in
  *" run "*)
    if [ -z "$TUNNEL_TOKEN" ]; then echo "ERR no token"; exit 1; fi
    echo "INF Starting tunnel tunnelID=test"
    sleep 1
    echo "INF Registered tunnel connection connIndex=0 location=test protocol=quic"
    ;;
  *)
    echo "INF Requesting new quick Tunnel on trycloudflare.com..."
    sleep 1
    n="$(cat data/e2e-share-count 2>/dev/null || echo 0)"; n=$((n + 1)); echo "$n" > data/e2e-share-count
    if [ "$n" = 1 ]; then echo "INF |  https://brave-test-runners.trycloudflare.com  |"; else echo "INF |  https://brave-test-runners-$n.trycloudflare.com  |"; fi
    ;;
esac
exec sleep 600
