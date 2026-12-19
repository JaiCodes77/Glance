$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# Pre-load Windows native assemblies ONCE for sub-100ms OCR, STT, and UI selection
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Speech
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]

$script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRT($op, $resultType) {
  $method = $script:AsTaskGeneric.MakeGenericMethod($resultType)
  $task = $method.Invoke($null, @($op))
  $task.Wait()
  return $task.Result
}

# Warm OCR engine
$script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $script:OcrEngine) {
  $script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
}

# Warm Speech Recognition engine
$script:Recognizer = $null
try {
  $installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  if ($installed.Count -gt 0) {
    $preferred = $installed | Where-Object { $_.Culture.Name -eq 'en-US' } | Select-Object -First 1
    if ($null -eq $preferred) { $preferred = $installed[0] }
    $script:Recognizer = New-Object System.Speech.Recognition.SpeechRecognitionEngine($preferred.Culture)
    $script:Recognizer.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  }
} catch {
  $script:Recognizer = $null
}

function Invoke-Ocr($imagePath, $cursorX, $cursorY) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  if ($null -eq $script:OcrEngine) {
    throw 'Windows OCR engine is unavailable.'
  }

  $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imagePath)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocrResult = Await-WinRT ($script:OcrEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  } finally {
    if ($stream) { $stream.Dispose() }
  }

  $lines = New-Object System.Collections.ArrayList
  $bestIdx = -1
  $bestDist = [double]::PositiveInfinity
  $hasCursor = ($null -ne $cursorX -and $null -ne $cursorY)

  $idx = 0
  foreach ($line in $ocrResult.Lines) {
    $lineText = $line.Text.Trim()
    if (-not $lineText) { continue }

    $minX = [double]::PositiveInfinity
    $minY = [double]::PositiveInfinity
    $maxX = 0.0
    $maxY = 0.0

    foreach ($w in $line.Words) {
      $r = $w.BoundingRect
      if ($r.X -lt $minX) { $minX = $r.X }
      if ($r.Y -lt $minY) { $minY = $r.Y }
      if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
      if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
    }

    if ($hasCursor -and $minX -ne [double]::PositiveInfinity) {
      $dx = 0.0
      if ($cursorX -lt $minX) { $dx = $minX - $cursorX }
      elseif ($cursorX -gt $maxX) { $dx = $cursorX - $maxX }

      $dy = 0.0
      if ($cursorY -lt $minY) { $dy = $minY - $cursorY }
      elseif ($cursorY -gt $maxY) { $dy = $cursorY - $maxY }

      # Weight vertical distance slightly higher so cursor selects the exact reading line
      $dist = [Math]::Sqrt(($dx * $dx) + ($dy * $dy * 2.2))
      if ($dist -lt $bestDist) {
        $bestDist = $dist
        $bestIdx = $idx
      }
    }

    [void]$lines.Add($lineText)
    $idx++
  }

  $cursorLine = ''
  $nearbyLines = @()
  if ($bestIdx -ge 0 -and $bestIdx -lt $lines.Count) {
    $cursorLine = $lines[$bestIdx]
    $start = [Math]::Max(0, $bestIdx - 4)
    $end = [Math]::Min($lines.Count - 1, $bestIdx + 4)
    for ($i = $start; $i -le $end; $i++) {
      if ($i -eq $bestIdx) {
        $nearbyLines += ">>> [LINE AT CURSOR] $($lines[$i])"
      } else {
        $nearbyLines += $lines[$i]
      }
    }
  }

  $sw.Stop()
  return @{
    text = ($lines -join "`n")
    cursorLine = $cursorLine
    nearbyText = ($nearbyLines -join "`n")
    lineCount = $lines.Count
    ms = $sw.ElapsedMilliseconds
  }
}

function Invoke-Stt($wavPath) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  if ($null -eq $script:Recognizer) {
    throw 'Windows Speech Recognizer (en-US) is not installed.'
  }

  $script:Recognizer.SetInputToWaveFile($wavPath)
  $parts = @()
  try {
    while ($true) {
      $res = $script:Recognizer.Recognize()
      if ($null -eq $res) { break }
      if ($res.Text) { $parts += $res.Text }
    }
  } catch {
    # EOF on wave file throws InvalidOperationException on next Recognize() call
  } finally {
    try { $script:Recognizer.SetInputToNull() } catch {}
  }

  $sw.Stop()
  return @{
    text = ($parts -join ' ').Trim()
    ms = $sw.ElapsedMilliseconds
  }
}

function Invoke-Selection() {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $selected = ''
  try {
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $el) {
      $patternObj = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$patternObj)) {
        $ranges = $patternObj.GetSelection()
        if ($ranges -and $ranges.Length -gt 0) {
          $texts = @()
          foreach ($range in $ranges) {
            $t = $range.GetText(1500)
            if ($t) { $texts += $t.Trim() }
          }
          $selected = ($texts -join ' ').Trim()
        }
      }
    }
  } catch {
    $selected = ''
  }
  $sw.Stop()
  return @{
    selectedText = $selected
    ms = $sw.ElapsedMilliseconds
  }
}

# Signal ready to Node parent
[Console]::Out.WriteLine((@{ ready = $true; hasOcr = ($null -ne $script:OcrEngine); hasStt = ($null -ne $script:Recognizer) } | ConvertTo-Json -Compress))
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line.Trim()) { continue }
  $reqId = $null
  try {
    $req = $line | ConvertFrom-Json
    $reqId = $req.id
    $op = $req.op

    $data = switch ($op) {
      'ocr'       { Invoke-Ocr $req.imagePath $req.cursorX $req.cursorY }
      'stt'       { Invoke-Stt $req.wavPath }
      'selection' { Invoke-Selection }
      'ping'      { @{ pong = $true } }
      default     { throw "Unknown op: $op" }
    }

    $resp = @{ id = $reqId; ok = $true; data = $data } | ConvertTo-Json -Compress -Depth 6
  } catch {
    $resp = @{ id = $reqId; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
  }

  [Console]::Out.WriteLine($resp)
  [Console]::Out.Flush()
}
