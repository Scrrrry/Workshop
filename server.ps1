param([switch]$NoBrowser, [int]$Port = 8080)
# ViewFinder local server (Windows PowerShell, no install needed)
#  - serves the site on http://localhost:8080/
#  - POST /api/save?file=<name>.json  ->  writes data/<name>.json (labels, AI score cache)
$port = $Port
$prefix = "http://localhost:$port/"
$root = $PSScriptRoot
$dataDir = Join-Path $root 'data'
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir | Out-Null }

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)

function Send-Text($response, [int]$status, [string]$text) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
    $response.StatusCode = $status
    $response.ContentType = 'text/plain; charset=utf-8'
    $response.ContentLength64 = $bytes.Length
    $response.OutputStream.Write($bytes, 0, $bytes.Length)
}

try {
    $listener.Start()
    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "  ViewFinder running at: $prefix" -ForegroundColor Green
    Write-Host "  Stop: close this window (or Ctrl+C)." -ForegroundColor Yellow
    Write-Host "==========================================================" -ForegroundColor Cyan

    if (-not $NoBrowser) { Start-Process $prefix }

    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response
        try {
            $localPath = [System.Uri]::UnescapeDataString($request.Url.AbsolutePath).TrimStart('/')

            # --- save endpoint -------------------------------------------------
            if ($request.HttpMethod -eq 'POST' -and $localPath -eq 'api/save') {
                $name = $request.QueryString['file']
                if ($name -notmatch '^[a-z0-9-]+\.json$') {
                    Send-Text $response 400 'invalid file name'
                } else {
                    $reader = New-Object System.IO.StreamReader($request.InputStream, [System.Text.Encoding]::UTF8)
                    $body = $reader.ReadToEnd()
                    $reader.Close()
                    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
                    [System.IO.File]::WriteAllText((Join-Path $dataDir $name), $body, $utf8NoBom)
                    Send-Text $response 200 'saved'
                }
                continue
            }

            # --- static files --------------------------------------------------
            if ([string]::IsNullOrEmpty($localPath)) { $localPath = 'index.html' }
            $fullPath = [System.IO.Path]::GetFullPath((Join-Path $root $localPath))
            if (-not $fullPath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $fullPath -PathType Leaf)) {
                Send-Text $response 404 '404 Not Found'
                continue
            }

            $contentBytes = [System.IO.File]::ReadAllBytes($fullPath)
            $ext = [System.IO.Path]::GetExtension($fullPath).ToLower()
            $contentType = switch ($ext) {
                '.html' { 'text/html; charset=utf-8' }
                '.css'  { 'text/css; charset=utf-8' }
                '.js'   { 'application/javascript; charset=utf-8' }
                '.mjs'  { 'application/javascript; charset=utf-8' }
                '.json' { 'application/json; charset=utf-8' }
                '.png'  { 'image/png' }
                '.jpg'  { 'image/jpeg' }
                '.jpeg' { 'image/jpeg' }
                '.webp' { 'image/webp' }
                '.svg'  { 'image/svg+xml' }
                '.glb'  { 'model/gltf-binary' }
                default { 'application/octet-stream' }
            }
            $response.ContentType = $contentType
            $response.Headers.Add('Cache-Control', 'no-cache')
            $response.ContentLength64 = $contentBytes.Length
            $response.OutputStream.Write($contentBytes, 0, $contentBytes.Length)
        } catch {
            try { Send-Text $response 500 $_.Exception.Message } catch { }
        } finally {
            $response.Close()
        }
    }
} finally {
    if ($listener.IsListening) { $listener.Stop() }
}
