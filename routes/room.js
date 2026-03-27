// server/routes/room.js — 房间管理路由
'use strict';

const { Router } = require('express');
const { getDb } = require('../db');
const { createDeck, shuffle, deal, calcRedPoints } = require('../engine/deck');
const crypto = require('crypto');

const router = Router();

function newId() {
  return crypto.randomBytes(10).toString('hex'); // 20位hex字符串
}

// ─── 辅助 ────────────────────────────────────────────────────
async function collections() {
  const db = await getDb();
  return {
    rooms:        db.collection('rooms'),
    room_private: db.collection('room_private'),
    room_hands:   db.collection('room_hands'),
  };
}

// ─── 路由 ────────────────────────────────────────────────────

// POST /api/room/getRoomInfo
router.post('/getRoomInfo', async (req, res) => {
  const { roomId } = req.body;
  const openid = req.openid;
  if (!roomId) return res.json({ error: '缺少roomId' });
  try {
    const { rooms } = await collections();
    const room = await rooms.findOne({ _id: roomId });
    if (!room) return res.json({ error: '房间不存在' });
    if (!room.playerList.some(p => p.openid === openid)) return res.json({ error: '你不在该房间中' });
    return res.json({ room });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

// POST /api/room/createRoom
router.post('/createRoom', async (req, res) => {
  const { nickname = '玩家', avatarUrl = '' } = req.body;
  const openid = req.openid;
  try {
    const { rooms, room_private, room_hands } = await collections();

    // 离开旧房间
    const existing = await rooms.findOne({
      phase: { $in: ['waiting', 'investing', 'playing', 'responding'] },
      'playerList.openid': openid,
    });
    if (existing) await _leaveRoom(openid, existing._id, { rooms, room_private, room_hands });

    const code = String(Math.floor(1000 + Math.random() * 9000));
    const roomId = newId();
    const now = new Date();
    await rooms.insertOne({
      _id: roomId,
      code,
      hostOpenid: openid,
      phase: 'waiting',
      playerList: [{ openid, nickname, avatarUrl, handCount: 0, exposedSets: [], jokerCount: 0, isReady: false }],
      dealerIndex: 0,
      currentTurnIndex: 0,
      turnPhase: 'discard',
      tableCard: null,
      pendingPlayers: [],
      responses: [],
      drawPileCount: 0,
      lastAction: null,
      roundScores: {},
      totalScores: { [openid]: 0 },
      roundCount: 0,
      firstDiscardDone: false,
      createdAt: now,
      lastActiveAt: now,
    });
    return res.json({ roomId, code });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

// POST /api/room/joinRoom
router.post('/joinRoom', async (req, res) => {
  const { code, nickname = '玩家', avatarUrl = '' } = req.body;
  const openid = req.openid;
  if (!code) return res.json({ error: '请输入房间码' });
  try {
    const { rooms } = await collections();
    const room = await rooms.findOne({ code, phase: 'waiting' });
    if (!room) return res.json({ error: '房间不存在或已开始' });
    if (room.playerList.some(p => p.openid === openid)) return res.json({ roomId: room._id, code });
    if (room.playerList.length >= 4) return res.json({ error: '房间已满' });
    await rooms.updateOne({ _id: room._id }, {
      $push: { playerList: { openid, nickname, avatarUrl, handCount: 0, exposedSets: [], jokerCount: 0, isReady: false } },
      $set: { [`totalScores.${openid}`]: 0, lastActiveAt: new Date() },
    });
    return res.json({ roomId: room._id, code });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

// POST /api/room/leaveRoom
router.post('/leaveRoom', async (req, res) => {
  const { roomId } = req.body;
  const openid = req.openid;
  if (!roomId) return res.json({ error: '缺少roomId' });
  try {
    const cols = await collections();
    await _leaveRoom(openid, roomId, cols);
    return res.json({ success: true });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

async function _leaveRoom(openid, roomId, { rooms, room_private, room_hands }) {
  const room = await rooms.findOne({ _id: roomId });
  if (!room) return;
  const remaining = room.playerList.filter(p => p.openid !== openid);
  if (remaining.length === 0) {
    await rooms.deleteOne({ _id: roomId });
    await room_private.deleteOne({ _id: roomId });
    await room_hands.deleteMany({ roomId });
  } else {
    const updates = { playerList: remaining, lastActiveAt: new Date() };
    if (room.hostOpenid === openid) updates.hostOpenid = remaining[0].openid;
    await rooms.updateOne({ _id: roomId }, { $set: updates });
  }
}

// POST /api/room/startGame
router.post('/startGame', async (req, res) => {
  const { roomId } = req.body;
  const openid = req.openid;
  if (!roomId) return res.json({ error: '缺少roomId' });
  try {
    const { rooms, room_private, room_hands } = await collections();
    const room = await rooms.findOne({ _id: roomId });
    if (!room) return res.json({ error: '房间不存在' });
    if (room.hostOpenid !== openid) return res.json({ error: '只有房主可以开始游戏' });
    if (room.playerList.length < 4) return res.json({ error: '需要4人才能开始' });
    if (room.phase !== 'waiting' && room.phase !== 'finished') return res.json({ error: '游戏已经开始' });

    const deck = shuffle(createDeck());
    const { hands, drawPile } = deal(deck);
    const players = room.playerList;

    // 写入手牌
    const handsObj = {};
    for (let i = 0; i < players.length; i++) {
      handsObj[players[i].openid] = hands[i];
      const docId = `${roomId}_${players[i].openid}`;
      await room_hands.replaceOne(
        { _id: docId },
        { _id: docId, roomId, openid: players[i].openid, cards: hands[i], redPoints: calcRedPoints(hands[i]) },
        { upsert: true }
      );
    }

    // 写入私有数据
    await room_private.replaceOne(
      { _id: roomId },
      { _id: roomId, drawPile, hands: handsObj },
      { upsert: true }
    );

    const dealerIndex = room.roundCount % 4;
    const updatedPlayers = players.map((p, i) => ({ ...p, handCount: hands[i].length, exposedSets: [], jokerCount: 0 }));

    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: 'investing',
        playerList: updatedPlayers,
        dealerIndex,
        currentTurnIndex: dealerIndex,
        drawPileCount: drawPile.length,
        firstDiscardDone: false,
        lastActiveAt: new Date(),
      }
    });
    return res.json({ success: true });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

// POST /api/room/getMyHand
router.post('/getMyHand', async (req, res) => {
  const { roomId } = req.body;
  const openid = req.openid;
  if (!roomId) return res.json({ error: '缺少roomId' });
  try {
    const { room_hands } = await collections();
    const doc = await room_hands.findOne({ _id: `${roomId}_${openid}` });
    return res.json({ cards: doc ? doc.cards : [], redPoints: doc ? doc.redPoints : 0 });
  } catch (e) {
    return res.json({ cards: [], redPoints: 0 });
  }
});

module.exports = router;
