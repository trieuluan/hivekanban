# Read the command inside the sandbox. Never interpolate it into a host command.
script=$(cat)
sh -c "$script" </dev/null >/dev/null 2>&1 &
pid=$!
for n in 1 2 3 4 5 6 7 8; do
    sleep 1
    kill -0 "$pid" 2>/dev/null || exit 81
    if [ "$1" = 0 ]; then
        [ "$n" -ge 3 ] && exit 0
    elif busybox nc -w 1 127.0.0.1 "$1" </dev/null >/dev/null 2>&1; then
        exit 0
    fi
done
exit 82
