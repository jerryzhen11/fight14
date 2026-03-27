// server/index.js — Express 入口
'use strict';

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const roomRouter = require('./routes/room');
const gameRouter = require('./routes/game');

const app = express();
const PORT = process.env.PORT || 3000;
const WX_APPID  = process.env.WX_APPID;
const WX_SECRET = process.env.WX_SECRET;

app.use(cors());
app.use(express.json());

// ─── 鉴权中间件 ──────────────────────────────────────────────
// 从请求头读取 openid，注入到 req.openid
app.use('/api/room', (req, res, next) => {
  const openid = req.headers['x-openid'];
  if (!openid) return res.json({ error: '未登录' });
  req.openid = openid;
  next();
});

app.use('/api/game', (req, res, next) => {
  const openid = req.headers['x-openid'];
  if (!openid) return res.json({ error: '未登录' });
  req.openid = openid;
  next();
});

// ─── 登录 ────────────────────────────────────────────────────
// POST /api/login   body: { code }  → { openid }
app.post('/api/login', async (req, res) => {
  const { code } = req.body;
  if (!code) return res.json({ error: '缺少code' });
  if (!WX_APPID || !WX_SECRET) return res.json({ error: '服务器未配置微信密钥' });

  try {
    const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${WX_APPID}&secret=${WX_SECRET}&js_code=${code}&grant_type=authorization_code`;
    const r = await fetch(url);
    const data = await r.json();
    if (data.errcode) return res.json({ error: `微信登录失败: ${data.errmsg}` });
    return res.json({ openid: data.openid });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

// ─── 业务路由 ────────────────────────────────────────────────
app.use('/api/room', roomRouter);
app.use('/api/game', gameRouter);

// 健康检查
app.get('/', (req, res) => res.send('fight14 server ok'));

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
