# Generate game audio assets: assets/audio/move.wav (stone click) and assets/audio/bgm.wav (loop BGM).
# Usage: powershell -ExecutionPolicy Bypass -File tools/gen-audio.ps1
# NOTE: keep this file PURE ASCII (no Chinese comments). Windows PowerShell 5.1
# reads BOM-less UTF-8 as ANSI/GBK; multi-byte comment tails can swallow line
# breaks and silently skip the next code line.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$dir = Join-Path $root 'assets\audio'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

function Write-Wav {
  param([string]$Path, [int]$SampleRate, [double[]]$Samples)
  $n = $Samples.Count
  $dataLen = $n * 2
  $ascii = [System.Text.Encoding]::ASCII

  # samples -> 16bit PCM bytes
  $pcm = New-Object 'Int16[]' $n
  for ($i = 0; $i -lt $n; $i++) {
    $v = [double]$Samples[$i]
    if ($v -gt 1.0) { $v = 1.0 }
    if ($v -lt -1.0) { $v = -1.0 }
    $pcm[$i] = [Int16][Math]::Round($v * 32000)
  }
  $dataBytes = New-Object 'byte[]' $dataLen
  [System.Buffer]::BlockCopy($pcm, 0, $dataBytes, 0, $dataLen)

  # 44-byte header: RIFF / WAVE / fmt (PCM 16bit mono) / data
  $head = New-Object 'System.Collections.Generic.List[byte]'
  $head.AddRange($ascii.GetBytes('RIFF'))
  $head.AddRange([BitConverter]::GetBytes([UInt32](36 + $dataLen)))
  $head.AddRange($ascii.GetBytes('WAVE'))
  $head.AddRange($ascii.GetBytes('fmt '))
  $head.AddRange([BitConverter]::GetBytes([UInt32]16))
  $head.AddRange([BitConverter]::GetBytes([UInt16]1))
  $head.AddRange([BitConverter]::GetBytes([UInt16]1))
  $head.AddRange([BitConverter]::GetBytes([UInt32]$SampleRate))
  $head.AddRange([BitConverter]::GetBytes([UInt32]($SampleRate * 2)))
  $head.AddRange([BitConverter]::GetBytes([UInt16]2))
  $head.AddRange([BitConverter]::GetBytes([UInt16]16))
  $head.AddRange($ascii.GetBytes('data'))
  $head.AddRange([BitConverter]::GetBytes([UInt32]$dataLen))
  if ($head.Count -ne 44) {
    throw ("bad wav header size: {0} (expected 44)" -f $head.Count)
  }

  $out = New-Object 'byte[]' (44 + $dataLen)
  $head.CopyTo($out, 0)
  [System.Buffer]::BlockCopy($dataBytes, 0, $out, 44, $dataLen)
  [System.IO.File]::WriteAllBytes($Path, $out)
  Write-Host ("written: {0} ({1} KB)" -f $Path, [Math]::Round((Get-Item $Path).Length / 1KB, 1))
}

# ---------- move.wav: short wooden stone click ----------
$sr = 44100
$n = [int]($sr * 0.14)
$mv = New-Object 'double[]' $n
$pi2 = 2 * [Math]::PI
for ($i = 0; $i -lt $n; $i++) {
  $t = $i / $sr
  $env = [Math]::Exp(-$t * 34) * [Math]::Min(1.0, $t / 0.0015)
  $mv[$i] = $env * (0.62 * [Math]::Sin($pi2 * 175 * $t) +
                    0.30 * [Math]::Sin($pi2 * 880 * $t) +
                    0.14 * [Math]::Sin($pi2 * 2400 * $t))
}
Write-Wav -Path (Join-Path $dir 'move.wav') -SampleRate $sr -Samples $mv

# ---------- bgm.wav: A pentatonic loop, 16 seconds, seamless ----------
$sr = 16000
$total = 16.0
$n = [int]($sr * $total)
$bg = New-Object 'double[]' $n

function Add-Pluck {
  param([double[]]$Buf, [int]$N, [int]$Sr, [double]$Freq, [double]$StartSec, [double]$DurSec, [double]$Vol, [double]$Decay)
  $start = [int][Math]::Round($StartSec * $Sr)
  $len = [int]($DurSec * $Sr)
  for ($k = 0; $k -lt $len; $k++) {
    $idx = ($start + $k) % $N   # wrap-around write keeps the loop seamless
    $t = $k / $Sr
    $env = [Math]::Exp(-$t * $Decay) * [Math]::Min(1.0, $t / 0.01)
    $s = [Math]::Sin($pi2 * $Freq * $t) +
         0.45 * [Math]::Sin($pi2 * 2 * $Freq * $t) * [Math]::Exp(-$t * 2) +
         0.18 * [Math]::Sin($pi2 * 3 * $Freq * $t) * [Math]::Exp(-$t * 3.5)
    $Buf[$idx] += $Vol * $env * $s
  }
}

$beat = 0.5  # seconds per beat (120 BPM, relaxed)
# bass notes, one root per 4 seconds: A - C - G - E
Add-Pluck $bg $n $sr 110.00 ($beat * 0)  4.5 0.16 0.5
Add-Pluck $bg $n $sr 130.81 ($beat * 8)  4.5 0.15 0.5
Add-Pluck $bg $n $sr  98.00 ($beat * 16) 4.5 0.15 0.5
Add-Pluck $bg $n $sr 164.81 ($beat * 24) 4.5 0.14 0.5

# melody line (A pentatonic: A C D E G)
$melody = @(
  @(0.0, 329.63), @(1.5, 392.00), @(3.0, 440.00), @(4.5, 392.00), @(6.0, 329.63), @(7.0, 293.66),
  @(8.0, 261.63), @(9.5, 293.66), @(11.0, 329.63), @(12.5, 392.00), @(14.0, 329.63), @(15.0, 293.66),
  @(16.0, 392.00), @(17.5, 329.63), @(19.0, 293.66), @(20.5, 261.63), @(22.0, 293.66), @(23.0, 329.63),
  @(24.0, 440.00), @(25.5, 523.25), @(27.0, 659.25), @(28.5, 587.33), @(30.0, 523.25), @(31.0, 440.00)
)
foreach ($note in $melody) {
  Add-Pluck $bg $n $sr $note[1] ($beat * $note[0]) 2.2 0.22 1.6
}
# sparse high accents
Add-Pluck $bg $n $sr 659.25 ($beat * 5.5) 2.0 0.08 1.8
Add-Pluck $bg $n $sr 783.99 ($beat * 21.5) 2.0 0.07 1.8

# normalize to 0.75 peak
$peak = 0.0001
for ($i = 0; $i -lt $n; $i++) {
  $a = [Math]::Abs($bg[$i])
  if ($a -gt $peak) { $peak = $a }
}
$g = 0.75 / $peak
for ($i = 0; $i -lt $n; $i++) { $bg[$i] *= $g }

Write-Wav -Path (Join-Path $dir 'bgm.wav') -SampleRate $sr -Samples $bg
