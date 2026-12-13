-- RunPass.app: double-click to start RunPass and open Admin; Quit (Dock / ⌘Q) stops it.
property runpassDir : "/Users/kirupakar/Desktop/QR/runpass"
property adminURL : "http://localhost:4000/admin"

on run
	if isRunning() then
		do shell script "open " & quoted form of adminURL
	else
		do shell script "export PATH=/usr/local/bin:/opt/homebrew/bin:$PATH; cd " & quoted form of runpassDir & " && nohup node scripts/app.mjs > data/app.log 2>&1 &"
	end if
end run

-- Clicking the Dock icon again opens Admin.
on reopen
	do shell script "open " & quoted form of adminURL
end reopen

on quit
	try
		do shell script "p=$(cat " & quoted form of (runpassDir & "/data/app.pid") & " 2>/dev/null); if [ -n \"$p\" ]; then kill $p 2>/dev/null; fi; rm -f " & quoted form of (runpassDir & "/data/app.pid") & "; true"
	end try
	continue quit
end quit

on isRunning()
	set r to do shell script "p=$(cat " & quoted form of (runpassDir & "/data/app.pid") & " 2>/dev/null); if [ -n \"$p\" ] && kill -0 $p 2>/dev/null; then echo yes; else echo no; fi"
	return r is "yes"
end isRunning
