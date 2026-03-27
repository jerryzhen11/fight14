// server/routes/game.js — 游戏内操作路由
'use strict';

const { Router } = require('express');
const { getDb } = require('../db');
const { calcRedPoints, isJoker } = require('../engine/deck');
const {
  canChi, findChiPartner, canPeng, findPengCards, canGang, findGangCards,
  canHu, detectSpecialWin, validateInvest, removeCards, removeCard,
} = require('../engine/rules');
const { settleScores } = require('../engine/scoring');

const router = Router();

// ─── 辅助 ────────────────────────────────────────────────────
async function cols() {
  const db = await getDb();
  return {
    rooms:        db.collection('rooms'),
    room_private: db.collection('room_private'),
    room_hands:   db.collection('room_hands'),
  };
}

async function getRoom(rooms, roomId) {
  const room = await rooms.findOne({ _id: roomId });
  if (!room) throw new Error('房间不存在');
  return room;
}

async function getPrivate(room_private, roomId) {
  const doc = await room_private.findOne({ _id: roomId });
  if (!doc) throw new Error('私有数据不存在');
  return doc;
}

async function getMyCards(room_hands, roomId, openid) {
  const doc = await room_hands.findOne({ _id: `${roomId}_${openid}` });
  return doc ? doc.cards : [];
}

async function updateMyCards(room_hands, roomId, openid, cards) {
  await room_hands.updateOne(
    { _id: `${roomId}_${openid}` },
    { $set: { cards, redPoints: calcRedPoints(cards) } }
  );
}

function playerIndex(room, openid) {
  return room.playerList.findIndex(p => p.openid === openid);
}

function nextIdx(room, cur) {
  return (cur + 1) % room.playerList.length;
}

// ─── 投牌 ───────────────────────────────────────────────────
router.post('/invest', async (req, res) => {
  const { roomId, sets = [] } = req.body;
  const openid = req.openid;
  if (!roomId) return res.json({ error: '缺少roomId' });
  try {
    const { rooms, room_private, room_hands } = await cols();
    const room = await getRoom(rooms, roomId);
    if (room.phase !== 'investing') return res.json({ error: '不在投牌阶段' });
    const myIndex = playerIndex(room, openid);
    if (myIndex !== room.currentTurnIndex) return res.json({ error: '还没轮到你投牌' });

    let myCards = await getMyCards(room_hands, roomId, openid);
    const validation = validateInvest(myCards, sets);
    if (!validation.valid) return res.json({ error: validation.error });
    myCards = validation.remaining;

    const priv = await getPrivate(room_private, roomId);
    const drawnCards = priv.drawPile.slice(0, validation.drawCount);
    const newDrawPile = priv.drawPile.slice(validation.drawCount);
    myCards = [...myCards, ...drawnCards];

    await updateMyCards(room_hands, roomId, openid, myCards);
    await room_private.updateOne({ _id: roomId }, { $set: { drawPile: newDrawPile, [`hands.${openid}`]: myCards } });

    const updatedPlayers = room.playerList.map((p, i) =>
      i !== myIndex ? p : { ...p, handCount: myCards.length, exposedSets: [...p.exposedSets, ...sets] }
    );

    const ni = nextIdx(room, myIndex);
    const allInvested = ni === room.dealerIndex;
    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: allInvested ? 'playing' : 'investing',
        playerList: updatedPlayers,
        currentTurnIndex: allInvested ? room.dealerIndex : ni,
        drawPileCount: newDrawPile.length,
        lastActiveAt: new Date(),
      }
    });
    return res.json({ success: true });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

// ─── 出牌 ───────────────────────────────────────────────────
router.post('/discard', async (req, res) => {
  const { roomId, card } = req.body;
  const openid = req.openid;
  if (!roomId || !card) return res.json({ error: '参数缺失' });
  try {
    const { rooms, room_private, room_hands } = await cols();
    const room = await getRoom(rooms, roomId);
    if (room.phase !== 'playing') return res.json({ error: '当前不能出牌' });
    if (room.turnPhase !== 'discard') return res.json({ error: '当前不是出牌时机' });
    const myIndex = playerIndex(room, openid);
    if (myIndex !== room.currentTurnIndex) return res.json({ error: '还没轮到你' });

    let myCards = await getMyCards(room_hands, roomId, openid);
    const newHand = removeCard(myCards, card);
    if (!newHand) return res.json({ error: '你没有这张牌' });

    await updateMyCards(room_hands, roomId, openid, newHand);
    await room_private.updateOne({ _id: roomId }, { $set: { [`hands.${openid}`]: newHand } });

    const otherPlayers = room.playerList.filter(p => p.openid !== openid).map(p => p.openid);
    const updatedPlayers = room.playerList.map((p, i) =>
      i !== myIndex ? p : { ...p, handCount: newHand.length }
    );

    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: 'responding',
        playerList: updatedPlayers,
        tableCard: { card, fromOpenid: openid, source: 'discard' },
        pendingPlayers: otherPlayers,
        responses: [],
        firstDiscardDone: true,
        lastAction: { type: 'discard', openid, cards: [card], ts: Date.now() },
        lastActiveAt: new Date(),
      }
    });
    return res.json({ success: true });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

// ─── 响应 ───────────────────────────────────────────────────
router.post('/respond', async (req, res) => {
  const { roomId, type, cards = [] } = req.body;
  const openid = req.openid;
  if (!roomId || !type) return res.json({ error: '参数缺失' });
  try {
    const { rooms, room_private, room_hands } = await cols();
    const room = await getRoom(rooms, roomId);
    if (room.phase !== 'responding') return res.json({ error: '当前不在响应阶段' });
    if (!room.pendingPlayers.includes(openid)) return res.json({ error: '你不在待响应名单中' });

    if (type !== 'pass') {
      const myCards = await getMyCards(room_hands, roomId, openid);
      const tableCard = room.tableCard.card;
      const tableSource = room.tableCard.source;
      if (type === 'chi') {
        if (tableSource === 'flip') return res.json({ error: '翻牌不能吃' });
        const discarderIdx = playerIndex(room, room.tableCard.fromOpenid);
        if (nextIdx(room, discarderIdx) !== playerIndex(room, openid)) return res.json({ error: '只有下家可以吃牌' });
        if (!canChi(myCards, tableCard)) return res.json({ error: '你不能吃这张牌' });
      } else if (type === 'peng') {
        if (!canPeng(myCards, tableCard)) return res.json({ error: '你不能碰这张牌' });
      } else if (type === 'gang') {
        if (!canGang(myCards, tableCard)) return res.json({ error: '你不能杠这张牌' });
      } else if (type === 'hu') {
        const myExposed = room.playerList.find(p => p.openid === openid)?.exposedSets || [];
        if (!canHu(myCards, tableCard, myExposed)) return res.json({ error: '你还不能胡' });
      }
    }

    const newResponses = [...room.responses, { openid, type, cards }];
    const remaining = room.pendingPlayers.filter(p => p !== openid);

    if (remaining.length > 0) {
      await rooms.updateOne({ _id: roomId }, {
        $set: { responses: newResponses, pendingPlayers: remaining, lastActiveAt: new Date() }
      });
      return res.json({ success: true, waiting: true });
    }

    return res.json(await resolveResponses(roomId, room, newResponses, { rooms, room_private, room_hands }));
  } catch (e) {
    return res.json({ error: e.message });
  }
});

async function resolveResponses(roomId, room, responses, { rooms, room_private, room_hands }) {
  const priority = { hu: 4, gang: 3, peng: 2, chi: 1, pass: 0 };
  const nonPass = responses.filter(r => r.type !== 'pass');

  if (nonPass.length === 0) {
    const fromIdx = playerIndex(room, room.tableCard.fromOpenid);
    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: 'playing', turnPhase: 'flip', tableCard: null,
        pendingPlayers: [], responses: [],
        currentTurnIndex: nextIdx(room, fromIdx),
        lastAction: { type: 'allPass', openid: null, cards: [], ts: Date.now() },
        lastActiveAt: new Date(),
      }
    });
    return { success: true, action: 'allPass' };
  }

  nonPass.sort((a, b) => priority[b.type] - priority[a.type]);
  const { openid: actorOpenid, type } = nonPass[0];
  return applyResponse(roomId, room, actorOpenid, type, room.tableCard.card, room.tableCard.fromOpenid, { rooms, room_private, room_hands });
}

async function applyResponse(roomId, room, actorOpenid, type, tableCard, fromOpenid, { rooms, room_private, room_hands }) {
  const actorIndex = playerIndex(room, actorOpenid);
  let myCards = await getMyCards(room_hands, roomId, actorOpenid);

  if (type === 'hu') {
    const myExposed = room.playerList[actorIndex]?.exposedSets || [];
    const specialWin = detectSpecialWin(myCards, myExposed, tableCard,
      actorIndex === room.dealerIndex, !room.firstDiscardDone, fromOpenid);
    const dianpao = fromOpenid !== actorOpenid;
    const winInfo = { exposedSets: myExposed, hand: myCards, winCard: tableCard, specialWin, dianpao, dianpaoBy: dianpao ? fromOpenid : null };
    const { delta, fan } = settleScores(room.playerList.map(p => p.openid), actorOpenid, winInfo);
    const newScores = { ...room.totalScores };
    for (const [pid, d] of Object.entries(delta)) newScores[pid] = (newScores[pid] || 0) + d;

    const updatedPlayers = room.playerList.map((p, i) => ({
      ...p, handCount: i === actorIndex ? myCards.length + 1 : p.handCount,
    }));
    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: 'finished', playerList: updatedPlayers, tableCard: null,
        pendingPlayers: [], responses: [], totalScores: newScores, roundScores: delta,
        roundCount: room.roundCount + 1,
        lastAction: { type: 'hu', openid: actorOpenid, cards: [tableCard], fan, ts: Date.now() },
        lastActiveAt: new Date(),
      }
    });
    return { success: true, action: 'hu', winner: actorOpenid, fan, delta };

  } else if (type === 'chi') {
    const partner = findChiPartner(myCards, tableCard);
    if (!partner) return { error: '无法找到吃牌配对' };
    myCards = removeCard(myCards, partner);
    const chiSet = { type: 'chi', cards: [tableCard, partner] };
    const updatedPlayers = room.playerList.map((p, i) =>
      i !== actorIndex ? p : { ...p, handCount: myCards.length, exposedSets: [...p.exposedSets, chiSet] }
    );
    await updateMyCards(room_hands, roomId, actorOpenid, myCards);
    await room_private.updateOne({ _id: roomId }, { $set: { [`hands.${actorOpenid}`]: myCards } });
    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: 'playing', turnPhase: 'discard', playerList: updatedPlayers,
        tableCard: null, pendingPlayers: [], responses: [], currentTurnIndex: actorIndex,
        lastAction: { type: 'chi', openid: actorOpenid, cards: [tableCard, partner], ts: Date.now() },
        lastActiveAt: new Date(),
      }
    });
    return { success: true, action: 'chi' };

  } else if (type === 'peng') {
    const pengCards = findPengCards(myCards, tableCard);
    myCards = removeCards(myCards, pengCards);
    const pengSet = { type: 'peng', cards: [tableCard, ...pengCards] };
    let updatedPlayers = room.playerList.map((p, i) =>
      i !== actorIndex ? p : { ...p, handCount: myCards.length, exposedSets: [...p.exposedSets, pengSet] }
    );
    await updateMyCards(room_hands, roomId, actorOpenid, myCards);
    await room_private.updateOne({ _id: roomId }, { $set: { [`hands.${actorOpenid}`]: myCards } });

    const priv = await getPrivate(room_private, roomId);
    let drawPile = priv.drawPile;
    if (drawPile.length > 0) {
      myCards = [...myCards, drawPile[0]];
      drawPile = drawPile.slice(1);
      await updateMyCards(room_hands, roomId, actorOpenid, myCards);
      await room_private.updateOne({ _id: roomId }, { $set: { drawPile, [`hands.${actorOpenid}`]: myCards } });
      updatedPlayers[actorIndex].handCount = myCards.length;
    }
    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: 'playing', turnPhase: 'discard', playerList: updatedPlayers,
        tableCard: null, pendingPlayers: [], responses: [], currentTurnIndex: actorIndex,
        drawPileCount: drawPile.length,
        lastAction: { type: 'peng', openid: actorOpenid, cards: [tableCard, ...pengCards], ts: Date.now() },
        lastActiveAt: new Date(),
      }
    });
    return { success: true, action: 'peng' };

  } else if (type === 'gang') {
    const gangCards = findGangCards(myCards, tableCard);
    myCards = removeCards(myCards, gangCards);
    const gangSet = { type: 'gang', cards: [tableCard, ...gangCards] };
    let updatedPlayers = room.playerList.map((p, i) =>
      i !== actorIndex ? p : { ...p, handCount: myCards.length, exposedSets: [...p.exposedSets, gangSet] }
    );
    await updateMyCards(room_hands, roomId, actorOpenid, myCards);
    await room_private.updateOne({ _id: roomId }, { $set: { [`hands.${actorOpenid}`]: myCards } });

    const priv = await getPrivate(room_private, roomId);
    let drawPile = priv.drawPile;
    const drawn = drawPile.slice(0, 2);
    drawPile = drawPile.slice(2);
    myCards = [...myCards, ...drawn];
    await updateMyCards(room_hands, roomId, actorOpenid, myCards);
    await room_private.updateOne({ _id: roomId }, { $set: { drawPile, [`hands.${actorOpenid}`]: myCards } });
    updatedPlayers[actorIndex].handCount = myCards.length;
    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: 'playing', turnPhase: 'discard', playerList: updatedPlayers,
        tableCard: null, pendingPlayers: [], responses: [], currentTurnIndex: actorIndex,
        drawPileCount: drawPile.length,
        lastAction: { type: 'gang', openid: actorOpenid, cards: [tableCard, ...gangCards], ts: Date.now() },
        lastActiveAt: new Date(),
      }
    });
    return { success: true, action: 'gang' };
  }

  return { error: '未知响应类型' };
}

// ─── 翻牌 ───────────────────────────────────────────────────
router.post('/flipCard', async (req, res) => {
  const { roomId } = req.body;
  const openid = req.openid;
  if (!roomId) return res.json({ error: '缺少roomId' });
  try {
    const { rooms, room_private, room_hands } = await cols();
    const room = await getRoom(rooms, roomId);
    if (room.phase !== 'playing') return res.json({ error: '当前不能翻牌' });
    if (room.turnPhase !== 'flip') return res.json({ error: '当前不是翻牌时机' });
    const myIndex = playerIndex(room, openid);
    if (myIndex !== room.currentTurnIndex) return res.json({ error: '还没轮到你翻牌' });

    const priv = await getPrivate(room_private, roomId);
    if (!priv.drawPile || priv.drawPile.length === 0) {
      await rooms.updateOne({ _id: roomId }, {
        $set: {
          phase: 'finished',
          lastAction: { type: 'draw', openid, cards: [], ts: Date.now() },
          lastActiveAt: new Date(),
        }
      });
      return res.json({ success: true, action: 'draw' });
    }

    const flippedCard = priv.drawPile[0];
    const newDrawPile = priv.drawPile.slice(1);
    await room_private.updateOne({ _id: roomId }, { $set: { drawPile: newDrawPile } });

    if (isJoker(flippedCard)) {
      let myCards = await getMyCards(room_hands, roomId, openid);
      let drawPile = newDrawPile;
      const replacement = drawPile.length > 0 ? drawPile[0] : null;
      if (replacement) drawPile = drawPile.slice(1);
      const jokerSet = { type: 'joker', cards: [flippedCard] };
      const updatedPlayers = room.playerList.map((p, i) =>
        i !== myIndex ? p : {
          ...p,
          handCount: myCards.length + (replacement ? 1 : 0),
          exposedSets: [...p.exposedSets, jokerSet],
        }
      );
      if (replacement) {
        myCards = [...myCards, replacement];
        await updateMyCards(room_hands, roomId, openid, myCards);
        await room_private.updateOne({ _id: roomId }, { $set: { drawPile, [`hands.${openid}`]: myCards } });
      }
      await rooms.updateOne({ _id: roomId }, {
        $set: {
          phase: 'playing', turnPhase: 'discard', playerList: updatedPlayers,
          drawPileCount: drawPile.length,
          lastAction: { type: 'flipJoker', openid, cards: [flippedCard], ts: Date.now() },
          lastActiveAt: new Date(),
        }
      });
      return res.json({ success: true, action: 'flipJoker', card: flippedCard });
    }

    const otherPlayers = room.playerList.filter(p => p.openid !== openid).map(p => p.openid);
    await rooms.updateOne({ _id: roomId }, {
      $set: {
        phase: 'responding',
        tableCard: { card: flippedCard, fromOpenid: openid, source: 'flip' },
        pendingPlayers: otherPlayers,
        responses: [],
        drawPileCount: newDrawPile.length,
        lastAction: { type: 'flip', openid, cards: [flippedCard], ts: Date.now() },
        lastActiveAt: new Date(),
      }
    });
    return res.json({ success: true, action: 'flip', card: flippedCard });
  } catch (e) {
    return res.json({ error: e.message });
  }
});

module.exports = router;
