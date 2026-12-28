# HSW365 Stream multistream relay

One stream in from the HSW365 Stream Multistream Studio (`stream/multistream.html`), out to YouTube, Twitch, Kick and one custom RTMP server at the same time.

- Browser encodes H.264 once (MediaRecorder) and sends it over a secure WebSocket (`/live`).
- `ffmpeg` copies the video (no re-encode), converts audio to AAC once, and fans out with the `tee` muxer (`onfail=ignore`, so one platform failing never stops the others).
- Stream keys live in the `stream_destinations` table, read only through the `stream-dest` Supabase function. The relay authenticates with `RELAY_SECRET` (its SHA-256 is in `stream_relay_config`). Keys never reach the browser or the logs.
- Only the owner (HSW365 owner PIN token) can go live. `{type:"start",dry:true}` runs a 20 s setup check that publishes nothing.

Render: Docker web service, root dir `multistream-relay`, env `RELAY_SECRET`. Health: `/health`.
