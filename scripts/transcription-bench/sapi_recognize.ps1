# Mirrors the app's native path (apps/desktop/src/main.ts): SAPI SpeechRecognitionEngine + DictationGrammar,
# but fed from wav files. Input: text file with one wav path per line. Output: JSON lines {file,text}.
param([string]$ListFile, [string]$OutFile)
Add-Type -AssemblyName System.Speech
$out = New-Object System.Collections.Generic.List[string]
foreach ($f in Get-Content $ListFile) {
  if (-not $f) { continue }
  $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine
  $rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $rec.SetInputToWaveFile($f)
  $parts = @()
  try {
    while ($true) {
      $r = $rec.Recognize([TimeSpan]::FromSeconds(10))
      if ($null -eq $r) { break }
      if ($r.Text) { $parts += $r.Text }
    }
  } catch { }
  $rec.Dispose()
  $obj = @{ file = [string]$f; text = ($parts -join ' ') }
  $out.Add(($obj | ConvertTo-Json -Compress))
}
[System.IO.File]::WriteAllLines($OutFile, $out)
