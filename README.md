# Pocket Worlds AR

**スマホのARで、動く3Dの世界と一緒に過ごせる。**
床をタップすると、粒が渦を巻いて集まり、小さな世界が組み上がります。滝は流れつづけ、縁の葉は風にゆれます。
ピンチで広げれば、部屋いっぱいの大きさに。

*Phone AR for living, moving 3D worlds. Tap the floor: particles swirl in and assemble a little world, its waterfall keeps falling and its edges flutter in the wind. Pinch to grow it to life size.*

![粒が渦を巻いて世界が組み上がり、滝が流れ出す](docs/assemble.gif)

**▶ デモ（Android の Chrome で開く）: https://yukkygtr-blip.github.io/pocket-worlds-ar/**

| 流れる滝 | ゼリーネコ |
|---|---|
| ![夕焼けの滝](docs/waterfall.jpg) | ![ゼリーネコ](docs/jelly-cat.jpg) |

## 止まった3Dではなく、動く世界

Gaussian Splat（写真のようにリアルな3Dの点群）は、ふつうは置物のように止まっています。
Pocket Worlds AR は、何十万個もの粒の一つ一つをスマホのGPUで毎フレーム動かして、世界に命を吹き込みます。

- **組み上がる演出**：置いた瞬間、粒が中心から渦を巻いて飛び出し、約3秒で景色の形にまとまります。遠くの空や夕日は最後にふわっと現れます。
- **流れる水**：滝の粒が上から下へ流れ続け、しぶきが横に散ります。斜めに落ちる滝にも合わせられます。
- **ゆれる縁**：丸く切り抜いた世界の縁が、木の葉のように少しずつゆれ続けます。

どれも元の3Dデータには手を加えず、表示するときに粒を動かしているだけです。どの世界にも組み上がりとゆらぎが付きます。

## 新しい世界を、スマホから作る

自分のPCでサーバーを動かすと、AR画面の「＋作る」から新しい世界を作れます。

- **文字で**：「夜の森にホタルが舞う小さな泉」のように日本語で書くだけ（音声入力も使えます）。Gemini が英語の指示文に整えます。
- **写真で**：スマホで撮った写真や手持ちの画像から、その場所の3Dの世界を作ります。

[World Labs](https://www.worldlabs.ai/) の Marble で生成し、数分でメニューに追加されます。完成すると、その場で組み上がります。
位置がずれていたら「大きさ・前後・高さ」のスライダーで直せます（世界ごとに記憶されます）。

## 使い方（デモ）

1. Android の Chrome でデモのURLを開く（ARCore 対応端末が必要）
2. 「ARで見る」→ スマホをゆっくり動かして床を探す
3. 白い輪をタップすると世界が組み上がる
4. ピンチで拡大縮小、横ドラッグで回転、「広げる」で実物大に

iPhone の Safari は WebXR の AR に対応していないため、PC と同じプレビュー表示になります。

## 自分のPCで動かす（世界を作る機能つき）

必要なもの：Python 3、Node.js、[image-blaster](https://github.com/neilsonnn/image-blaster)（World Labs の生成スクリプト。`.env` に World Labs のAPIキー）、`GEMINI_API_KEY`（任意。日本語を英語の指示文に整える）

```sh
git clone https://github.com/yukkygtr-blip/pocket-worlds-ar
git clone https://github.com/neilsonnn/image-blaster   # 隣に置く（別の場所なら IMAGE_BLASTER_DIR で指定）
cd pocket-worlds-ar
python serve.py 192.168.x.x 8790   # PCのWi-FiのIPアドレスとポート
```

起動すると `http://192.168.x.x:8790/?key=...` のように合言葉つきのURLが表示されます。スマホで一度開けば合言葉を覚え、「＋作る」が出ます。

WebXR は HTTPS が必要です。家のLANで http のまま試すときは、スマホの Chrome で `chrome://flags` →「Insecure origins treated as secure」にPCのURLを登録してください。

### 公開するときの注意

- サーバーは試すときだけ起動し、家のWi-Fiの中だけで使ってください。インターネットには公開しないでください。
- 生成のたびに World Labs のクレジットを使います。合言葉（`.token`）を知っている人だけが生成できます。
- 作った世界（`splats/worlds.json` と `.spz`）、アップロードした写真（`uploads/`）、合言葉は Git に入らないようにしてあります。

## しくみ

- 表示：[three.js](https://threejs.org/) + [Spark](https://sparkjs.dev/)（Gaussian Splat レンダラー）
- AR：WebXR（immersive-ar、hit-test、dom-overlay）
- 動き：Spark の dyno（GPUで動くシェーダーの部品）で、粒の位置・大きさ・色・透明度を毎フレーム書き換えています（[motion.js](motion.js)）
- 丸い切り抜き：中心からの距離で粒の透明度を下げ、広大な世界を手のひらサイズのジオラマにします。遠くの空だけは残します
- 自動の位置合わせ：生成された世界で、カメラ前方の粒までの距離の中央値から主役の位置を推定します

## ファイル

| ファイル | 内容 |
|---|---|
| `index.html` | 画面とボタン |
| `main.js` | AR、配置、ジェスチャー、世界の一覧、作成画面 |
| `motion.js` | 組み上がり・流れる水・ゆらぎ（GPU） |
| `serve.py` | 静的配信と生成API（PCで動かす） |
| `splats/` | 見本の世界（軽量版 150k） |

## ライセンス

コードは [MIT](LICENSE)。`splats/` の見本の世界は World Labs Marble で生成したものです。
