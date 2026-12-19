# PDF工房

ブラウザだけで動くPDFの閲覧・編集アプリです。サーバー側の処理はありません。

- 編集: テキスト追加・文字修正・画像・ハイライト・白塗り・枠・ペン・スタンプ・署名・付箋、範囲選択
- 整理: 結合・分割・並べ替え・回転・削除・抽出・白紙挿入
- 変換: Word / Excel / PowerPoint / 画像 / HTML / スキャンPDF ⇄ PDF
- フォーム入力、OCR（Tesseract.js または Claude）、2つのPDFの差分比較、レビュー用リンク共有（claude.ai 上）

## 構成

| パス | 内容 |
| --- | --- |
| `pdf-studio/index.html` | 画面 |
| `pdf-studio/style.css` | 見た目 |
| `pdf-studio/core.js` | 状態・表示・編集ツール・ページ整理・PDF保存 |
| `pdf-studio/redact.js` | 白塗りの下の文字をPDFの内容から取り除く |
| `pdf-studio/convert.js` | Office・画像・HTMLとの変換 |
| `pdf-studio/extras.js` | 検索・フォーム・OCR・比較・共有・サンプル文書・起動処理 |
| `pdf-studio/fonts/` | 保存時に埋め込む日本語フォント BIZ UDPゴシック（SIL OFL、`OFL.txt`） |
| `tools/serve.ps1` | 開発用の簡易サーバー |

## 動かし方

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/serve.ps1
```

ブラウザで http://127.0.0.1:8765/ を開きます。Python や Node.js は不要です。

## メモ

- ライブラリ（pdf.js 3.11.174、pdf-lib 1.17.1 など）はCDNから読み込みます。
- 日本語フォントは部分埋め込みすると fontkit で漢字が欠けるため、丸ごと埋め込んでいます（保存PDFが約3MB増えます）。
- claude.ai のアーティファクト版（ID `87972a18-ab09-432d-96b3-f0e52553480e`）は、downloads・assets・db・sample（画像あり）の機能を宣言しています。
