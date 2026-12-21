# Synthesize every phrase with each installed SAPI voice -> 16-bit 22.05k mono wav
param([string]$PhrasesJson, [string]$OutDir)
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force $OutDir | Out-Null
$phrases = Get-Content -Raw $PhrasesJson | ConvertFrom-Json
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($v in $s.GetInstalledVoices()) {
  $name = ($v.VoiceInfo.Name -replace 'Microsoft | Desktop','' -replace '\s','').ToLower()
  $s.SelectVoice($v.VoiceInfo.Name)
  foreach ($p in $phrases) {
    $f = Join-Path $OutDir ("sapi-$name--" + $p.id + ".wav")
    if (Test-Path $f) { continue }
    $s.SetOutputToWaveFile($f, $fmt)
    $s.Speak($p.text)
    $s.SetOutputToNull()
  }
}
