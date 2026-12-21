#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 public/index.html + scripts/demo_mock.html 合成一个可离线点击的演示文件。
用法：python scripts/make_demo.py [输出路径]
"""
import pathlib, sys, subprocess, tempfile, os

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "public" / "index.html"
MOCK = ROOT / "scripts" / "demo_mock.html"
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else (ROOT / "demo.html")

def js_check(text, label):
    """把所有内联 <script> 逐块抽出来用 node --check 校验，语法错直接拦下（浏览器会静默白屏）"""
    import re
    blocks = re.findall(r"<script>(.*?)</script>", text, re.S)
    if not blocks:
        sys.exit(f"{label} 里找不到 <script> 块")
    for idx, js in enumerate(blocks):
        fd, tmp = tempfile.mkstemp(suffix=".js")
        os.close(fd)
        pathlib.Path(tmp).write_text(js, encoding="utf-8")
        try:
            r = subprocess.run(["node", "--check", tmp], capture_output=True, text=True)
        finally:
            os.unlink(tmp)
        if r.returncode != 0:
            sys.exit(f"{label} 第 {idx+1} 个 <script> 语法有错，先修再部署：\n{r.stderr.strip()[-1500:]}")

html = SRC.read_text(encoding="utf-8")
js_check(html, "public/index.html")
mock = MOCK.read_text(encoding="utf-8")
if "<body>" not in html:
    sys.exit("index.html 里找不到 <body>")
out = html.replace("<body>", "<body>\n" + mock + "\n", 1)
# 本地演示：跳过「没登录就跳登录页」的判断，直接按 mock 用户渲染
if "if (r.status === 401) { showLogin(); throw new Error('请先登录'); }" in out:
    out = out.replace("if (r.status === 401) { showLogin(); throw new Error('请先登录'); }",
                      "if (r.status === 401 && !window.__DEMO__) { showLogin(); throw new Error('请先登录'); }", 1)
elif "if(S.sid) boot(); else showLogin();" in out:
    # 新版前端：启动入口只有一行，演示模式下没有 sid 也要直接 boot
    out = out.replace("if(S.sid) boot(); else showLogin();",
                      "if(S.sid || window.__DEMO__) boot(); else showLogin();", 1)
else:
    sys.exit("index.html 里找不到登录跳转/启动入口那一行，make_demo 补丁失效")
out = out.replace("<title>keflow</title>",
                  "<title>keflow（界面演示）</title>", 1)
js_check(out, "合成后的 demo.html")
OUT.write_text(out, encoding="utf-8")
print(f"已生成 {OUT}  ({len(out.encode('utf-8')):,} 字节)")
