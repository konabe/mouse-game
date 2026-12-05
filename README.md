# mouse-game

WebSocket (`ws`) を使ったマルチプレイのマウスゲーム。出現するチーズ 🧀 に先に触れた人が得点。

## ローカル実行
```
npm install
npm start   # http://localhost:3000
```

## Render へのデプロイ
1. このリポジトリを GitHub に push
2. Render ダッシュボード → New → Blueprint → リポジトリを選択（`render.yaml` を自動検出）
   - 手動の場合は Web Service、Build: `npm install`、Start: `npm start`
3. Render は WebSocket を標準サポート。無料プランは無通信時にスリープします。
