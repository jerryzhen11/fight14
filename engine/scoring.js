// engine/scoring.js — 番数计算与结算
'use strict';

const { isJoker } = require('./deck');

function calculateFan(winInfo) {
  const { exposedSets = [], specialWin = {} } = winInfo;
  let fan = 0;
  if (specialWin.tianzou) fan += 3;
  if (specialWin.jiedi)   fan += 3;
  if (specialWin.quanhong) fan += 3;
  if (specialWin.quanhei)  fan += 3;
  for (const set of exposedSets) {
    if (set.type === 'joker') fan += 1;
    else if (set.type === 'peng') fan += set.cards.every(c => isJoker(c)) ? 4 : 1;
    else if (set.type === 'gang') fan += 2;
  }
  return { fan: Math.min(fan, 5) };
}

function settleScores(players, winnerOpenid, winInfo, baseScore = 1) {
  const { fan } = calculateFan(winInfo);
  const unitScore = baseScore * Math.pow(2, fan);
  const delta = {};
  for (const p of players) delta[p] = 0;
  if (winInfo.dianpao && winInfo.dianpaoBy) {
    delta[winInfo.dianpaoBy] = -(unitScore * 3);
    delta[winnerOpenid] = unitScore * 3;
  } else {
    for (const p of players) {
      if (p !== winnerOpenid) {
        delta[p] = -unitScore;
        delta[winnerOpenid] += unitScore;
      }
    }
  }
  return { delta, fan, unitScore };
}

module.exports = { calculateFan, settleScores };
