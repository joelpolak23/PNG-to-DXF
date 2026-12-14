# Regenerate the offline single-file release from the split source.
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$html = [IO.File]::ReadAllText((Join-Path $project 'index.html'))
$style = [IO.File]::ReadAllText((Join-Path $project 'style.css'))
$nl = [Environment]::NewLine
$html = $html.Replace('<link rel="stylesheet" href="style.css">', "<style>$nl$style$nl</style>")
$slots = [regex]::Matches($html, '<script defer src="([^"]+)"></script>')
if ($slots.Count -eq 0) { throw 'No application scripts found in index.html.' }
$scripts = foreach ($slot in $slots) {
    $script = [IO.File]::ReadAllText((Join-Path $project $slot.Groups[1].Value))
    if ($script -match '(?i)</script') { throw "An inline closing script tag was found in $($slot.Groups[1].Value)." }
    $html = $html.Replace($slot.Value, '')
    $script
}
$end = "$nl<script>$nl" + ($scripts -join $nl) + "$nl</script>$nl</body>"
$html = $html.Replace('</body>', $end)
[IO.File]::WriteAllText((Join-Path $project 'png-to-dxf.html'), $html)

