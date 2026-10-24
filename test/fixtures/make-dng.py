"""生成一个最小合法 DNG（TIFF/CFA，未压缩 16bit），用于端到端验证 RAW 全分辨率解码链路。

要点（TIFF 6.0）：
- tag 的 value/offset 字段只有 4 字节：count × typesize ≤ 4 时必须**内联**存值，
  否则才放指向额外数据区的偏移。早期版本把 CFAPattern/BlackLevel 等误存为指针，
  LibRaw 因此丢弃 CFA 模式，解出来是逐像素棋盘。
- 单一 IFD（IFD0 即 raw 帧），RGGB CFA，BlackLevel=0 / WhiteLevel=65535。

用法：python make-dng.py [W] [H] [out.dng] [pattern]

pattern:
  ramp（默认）平滑二维渐变（横向 85% + 纵向 15%）——用于校验解拜耳 + 色调映射的单调性
  wave        二维正弦（横向与纵向各 1/4 周期）——用于校验「机身标准画幅裁剪」的像素级对位：
              梯度陡峭，偏移错 2 像素就会产生 ~18 级差异，远大于色调曲线增益差异带来的噪声，
              因此能真正判别裁剪原点，而不是被增益差淹没。
"""
import math
import struct
import sys

W = int(sys.argv[1]) if len(sys.argv) > 1 else 96
H = int(sys.argv[2]) if len(sys.argv) > 2 else 64
OUT = sys.argv[3] if len(sys.argv) > 3 else "synth.dng"
PATTERN = sys.argv[4] if len(sys.argv) > 4 else "ramp"

BYTE, ASCII, SHORT, LONG, RATIONAL, SRATIONAL = 1, 2, 3, 4, 5, 10
TYPE_SIZE = {BYTE: 1, ASCII: 1, SHORT: 2, LONG: 4, RATIONAL: 8, SRATIONAL: 8}


def pack(typ, vals):
    """把 tag 值序列化成 TIFF 存储形态（不含内联/指针决策）"""
    if typ == BYTE:
        return bytes(vals)
    if typ == ASCII:
        return vals if isinstance(vals, bytes) else vals.encode("ascii") + b"\x00"
    if typ == SHORT:
        return struct.pack("<%dH" % len(vals), *vals)
    if typ == LONG:
        return struct.pack("<%dI" % len(vals), *vals)
    if typ == SRATIONAL:
        return b"".join(struct.pack("<ii", a, b) for a, b in vals)
    if typ == RATIONAL:
        return b"".join(struct.pack("<II", a, b) for a, b in vals)
    raise ValueError(typ)


# 像素数据：两种可校验图案
def sample(x, y):
    if PATTERN == "wave":
        # 二维正弦：横/纵各 1/4 周期（周期 16px），范围 0.05~0.95，可分离
        return 0.5 + 0.225 * math.sin(2 * math.pi * x / 16) + 0.225 * math.sin(2 * math.pi * y / 16)
    # 默认 ramp：平滑二维渐变（横向 85% + 纵向 15%），保证解拜耳后是干净可校验的灰阶
    return 0.85 * (x / (W - 1)) + 0.15 * (y / (H - 1))


pixels = bytearray()
for y in range(H):
    for x in range(W):
        pixels += struct.pack("<H", int(sample(x, y) * 65535))

raw_tags = [
    (254, LONG, [0]),                       # NewSubfileType
    (256, LONG, [W]),                       # ImageWidth
    (257, LONG, [H]),                       # ImageLength
    (258, SHORT, [16]),                     # BitsPerSample
    (259, SHORT, [1]),                      # Compression = none
    (262, SHORT, [32803]),                  # PhotometricInterpretation = CFA
    (271, ASCII, b"LumTest\x00"),           # Make
    (272, ASCII, b"Synthetic RAW\x00"),     # Model
    (273, LONG, [0]),                       # StripOffsets（稍后回填）
    (277, SHORT, [1]),                      # SamplesPerPixel
    (278, LONG, [H]),                       # RowsPerStrip
    (279, LONG, [W * H * 2]),               # StripByteCounts
    (284, SHORT, [1]),                      # PlanarConfiguration = chunky
    (33421, SHORT, [2, 2]),                 # CFARepeatPatternDim  → 内联
    (33422, BYTE, [0, 1, 1, 2]),            # CFAPattern (RGGB)    → 内联
    (50706, BYTE, [1, 4, 0, 0]),            # DNGVersion           → 内联
    (50707, BYTE, [1, 1, 0, 0]),            # DNGBackwardVersion   → 内联
    (50708, ASCII, b"LumTest Synthetic RAW\x00"),  # UniqueCameraModel → 指针
    (50710, BYTE, [0, 1, 2]),               # CFAPlaneColor        → 内联
    (50711, SHORT, [1]),                    # CFALayout = rectangular
    (50714, LONG, [0]),                     # BlackLevel           → 内联
    (50717, LONG, [65535]),                 # WhiteLevel           → 内联
    (50721, SRATIONAL, [(1, 1), (0, 1), (0, 1), (0, 1), (1, 1), (0, 1), (0, 1), (0, 1), (1, 1)]),
    (50728, SRATIONAL, [(1, 1), (1, 1), (1, 1)]),   # AsShotNeutral
    (50778, SHORT, [21]),                   # CalibrationIlluminant1 = D65
]
raw_tags.sort(key=lambda t: t[0])

IFD_OFFSET = 8
IFD_SIZE = 2 + len(raw_tags) * 12 + 4
extra = bytearray()


def put_extra(data: bytes, align: int = 2) -> int:
    while len(extra) % align:
        extra.append(0)
    off = len(extra)
    extra.extend(data)
    return off


extra_base = IFD_OFFSET + IFD_SIZE
while extra_base % 2:
    extra_base += 1

# 先把所有超长 tag 写进额外区，得到偏移；再回填 StripOffsets
entries = []
for tag, typ, vals in raw_tags:
    data = pack(typ, vals)
    count = len(vals) if typ != ASCII else len(data)
    if len(data) <= 4:
        entries.append([tag, typ, count, data + b"\x00" * (4 - len(data)), None])
    else:
        entries.append([tag, typ, count, None, put_extra(data, TYPE_SIZE[typ])])

pixel_offset = extra_base + len(extra)
while pixel_offset % 2:
    pixel_offset += 1
for e in entries:
    if e[0] == 273:
        e[3] = struct.pack("<I", pixel_offset)

out = bytearray()
out += b"II" + struct.pack("<H", 42) + struct.pack("<I", IFD_OFFSET)
out += struct.pack("<H", len(entries))
for tag, typ, count, inline, ptr in entries:
    if ptr is None:
        value = inline
    else:
        value = struct.pack("<I", extra_base + ptr)
    out += struct.pack("<HHI", tag, typ, count) + value
out += struct.pack("<I", 0)
while len(out) < extra_base:
    out.append(0)
out += extra
while len(out) < pixel_offset:
    out.append(0)
out += pixels

open(OUT, "wb").write(bytes(out))
print(f"wrote {OUT}: {W}x{H}, {len(out)} bytes, pixelOffset={pixel_offset}, tags={len(entries)}")
