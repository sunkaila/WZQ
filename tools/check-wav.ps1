# 验证 WAV 文件头是否为有效 PCM 格式
foreach ($f in 'd:\wzq\assets\audio\move.wav', 'd:\wzq\assets\audio\bgm.wav') {
  $b = [System.IO.File]::ReadAllBytes($f)
  $s = [System.Text.Encoding]::ASCII
  $riff = $s.GetString($b[0..3])
  $wave = $s.GetString($b[8..11])
  $fmt = $s.GetString($b[12..15])
  $fmtLen = [BitConverter]::ToUInt32($b, 16)
  $audioFmt = [BitConverter]::ToUInt16($b, 20)
  $ch = [BitConverter]::ToUInt16($b, 22)
  $sr = [BitConverter]::ToUInt32($b, 24)
  $bits = [BitConverter]::ToUInt16($b, 34)
  $dataTag = $s.GetString($b[36..39])
  $dataLen = [BitConverter]::ToUInt32($b, 40)
  $dur = [Math]::Round($dataLen / 2.0 / $ch / $sr, 2)
  # 峰值/有效值（RMS）检查，确认音频非静音
  $peak = 0.0
  $sum = 0.0
  $count = [int]($dataLen / 2)
  for ($i = 0; $i -lt $count; $i++) {
    $v = [BitConverter]::ToInt16($b, 44 + $i * 2)
    $a = [Math]::Abs($v)
    if ($a -gt $peak) { $peak = $a }
    $sum += $v * $v
  }
  $rms = [Math]::Sqrt($sum / $count)
  Write-Host ("{0}`n  RIFF={1} WAVE={2} {3} fmtLen={4} audioFmt={5} ch={6} sr={7} bits={8}`n  {9} dataLen={10} actual={11} totalSize={12} duration={13}s peak={14} rms={15}" -f `
    $f, $riff, $wave, $fmt, $fmtLen, $audioFmt, $ch, $sr, $bits, $dataTag, $dataLen, ($b.Length - 44), $b.Length, $dur, $peak, [Math]::Round($rms, 1))
}
