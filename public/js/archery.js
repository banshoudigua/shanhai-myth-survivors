/* public/js/archery.js —— 后羿射日小游戏（第 118 轮）
 *
 * 这里只做「画面 + 采集点击 + 算本局分」，规则/达标/发奖一律交给 VS.CODEX 与
 * VS_PROGRESS —— 与其余局外体系同一条纪律，页面不得自己判资格、自己加灵玉。
 *
 * ★目标位置/时刻用页面自己的 LCG，不碰 sim 的 nextRand（射日不进世界、不进快照）。
 * ★几何绘制金乌，不做像素矩阵：能动会响的东西用几何绘制（项目硬纪律）。
 * ★画面只有暗红底 + 琥珀金金乌 + 火冠偏亮，绝无紫色/紫蓝。
 * ★不用 try/catch：初始化缺依赖时直接 return 并在 console 打点，便于定位。
 */
(function () {
  'use strict';

  var Vue = window.Vue;
  var CODEX = window.VS && window.VS.CODEX;
  var P = window.VS_PROGRESS;

  // 依赖缺失时把原因打到 console，而不是静默白屏（便于进一步定位是哪一步没挂上）
  if (!Vue || !CODEX || !P || !CODEX.ARCHERY) {
    console.error('[archery] 依赖未就绪', { Vue: !!Vue, CODEX: !!CODEX, P: !!P });
    return;
  }

  var RULE = CODEX.ARCHERY;

  Vue.createApp({
    data: function () {
      var st = P.archeryTrialState();
      return {
        phase: 'ready',        // ready / playing / over
        state: st,
        score: 0,
        leftSec: RULE.roundSec,
        lastScore: 0,
        lastReward: 0,
        lastGained: [],
        hitScore: RULE.hitScore,
        perfectScore: RULE.perfectScore,
        roundSec: RULE.roundSec
      };
    },
    computed: {
      lastRewardText: function () {
        var names = [];
        for (var i = 0; i < this.lastGained.length; i++) {
          names.push(RULE.tierGoals[this.lastGained[i]] + ' 分档 +' + RULE.tierJade[this.lastGained[i]] + ' 灵玉');
        }
        return '达标：' + names.join('、') + '，共 +' + this.lastReward + ' 灵玉';
      }
    },
    mounted: function () {
      this.canvas = this.$refs.canvas;
      this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
      this.birds = [];
      this.rng = 1;
      this.spawnAcc = 0;
      this.elapsed = 0;
      this.lastFrame = 0;
      this.raf = 0;
      this.resize();
      this.drawIdle();
      var self = this;
      this.onResize = function () { self.resize(); if (self.phase !== 'playing') self.drawIdle(); };
      window.addEventListener('resize', this.onResize);
      // 调试句柄：给浏览器回归脚本读纯状态（响应式对象要洗成纯对象，否则 CDP 拿到 {}）
      window.VS_ARCHERY = {
        phase: function () { return self.phase; },
        score: function () { return self.score; },
        state: function () {
          var s = self.state;
          return { day: s.day, best: s.best, claimedCount: s.claimedCount,
            tiers: s.tiers.map(function (t) { return { need: t.need, reward: t.reward, met: t.met, claimed: t.claimed }; }) };
        },
        // 调试：返回在场金乌的画布坐标，供测试派发真实 pointerdown（洗成纯对象）
        birds: function () {
          if (!self.birds) return [];
          var out = [];
          for (var i = 0; i < self.birds.length; i++) {
            var b = self.birds[i];
            if (b.alive) out.push({ x: b.x, y: b.y, perfect: b.perfect });
          }
          return out;
        },
        // 调试画布左上角（视口坐标），把画布坐标换成页面坐标
        canvasBox: function () {
          if (!self.canvas) return { left: 0, top: 0 };
          var r = self.canvas.getBoundingClientRect();
          return { left: r.left, top: r.top };
        },
        // 供测试置分并触发发奖：走真实 awardArchery，不绕过 progress
        award: function (score, opts) { return self.finishWithScore(score, opts); }
      };
    },
    beforeUnmount: function () {
      cancelAnimationFrame(this.raf);
      window.removeEventListener('resize', this.onResize);
    },
    methods: {
      // 页面自己的 LCG：射日不进世界，绝不消耗 sim 的随机流
      rand: function () {
        this.rng = (this.rng * 48271) % 2147483647;
        return this.rng / 2147483647;
      },
      resize: function () {
        if (!this.canvas) return;
        var box = this.canvas.getBoundingClientRect();
        var w = Math.max(1, Math.round(box.width));
        var h = Math.max(1, Math.round(box.height));
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        if (this.ctx) this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.cssW = w;
        this.cssH = h;
      },
      startRound: function () {
        this.score = 0;
        this.elapsed = 0;
        this.spawnAcc = 0;
        this.birds = [];
        this.rng = (Date.now() & 0x7fffffff) || 1;
        this.phase = 'playing';
        this.leftSec = RULE.roundSec;
        this.lastFrame = 0;
        var self = this;
        cancelAnimationFrame(this.raf);
        var loop = function (ts) {
          if (self.phase !== 'playing') return;
          if (!self.lastFrame) self.lastFrame = ts;
          var dt = Math.min(0.05, (ts - self.lastFrame) / 1000);
          self.lastFrame = ts;
          self.step(dt);
          self.draw();
          if (self.phase === 'playing') self.raf = requestAnimationFrame(loop);
        };
        this.raf = requestAnimationFrame(loop);
      },
      step: function (dt) {
        this.elapsed += dt;
        this.leftSec = Math.max(0, Math.ceil(RULE.roundSec - this.elapsed));
        // 每 0.62 息放一只，约30息放满 48 只；约 1/6 是火冠金乌
        this.spawnAcc += dt;
        while (this.spawnAcc >= 0.62) {
          this.spawnAcc -= 0.62;
          var perfect = this.rand() < 0.16;
          this.birds.push({
            x: this.cssW + 28,
            y: 26 + this.rand() * Math.max(1, this.cssH - 52),
            vx: 62 + this.rand() * 58,          // px/s，向左飞
            flap: this.rand() * 6.28,
            perfect: perfect,
            r: perfect ? 18 : 15,
            alive: true
          });
        }
        for (var i = 0; i < this.birds.length; i++) {
          var b = this.birds[i];
          if (!b.alive) continue;
          b.x -= b.vx * dt;
          b.flap += dt * 9;
          if (b.x < -30) b.alive = false;       // 飞出天穹算漏过，不扣分
        }
        if (this.elapsed >= RULE.roundSec) this.finish();
      },
      onPointerDown: function (ev) {
        if (this.phase !== 'playing' || !this.canvas) return;
        var box = this.canvas.getBoundingClientRect();
        var px = ev.clientX - box.left;
        var py = ev.clientY - box.top;
        // 从右往左找最靠前（最左、最新）的命中目标：金黄乌优先，避免叠鸟时误判
        var best = -1;
        var bestX = Infinity;
        for (var i = 0; i < this.birds.length; i++) {
          var b = this.birds[i];
          if (!b.alive) continue;
          var dx = px - b.x;
          var dy = py - b.y;
          if (dx * dx + dy * dy <= (b.r + 10) * (b.r + 10) && b.x < bestX) {
            best = i;
            bestX = b.x;
          }
        }
        if (best < 0) return;
        var hit = this.birds[best];
        hit.alive = false;
        this.score += hit.perfect ? RULE.perfectScore : RULE.hitScore;
      },
      // 一局结束：分数封顶交给 CODEX，发奖交给 PROGRESS，页面只显示结果
      finish: function () {
        cancelAnimationFrame(this.raf);
        this.finishWithScore(this.score);
      },
      finishWithScore: function (score, opts) {
        var res = P.awardArchery(score, opts);
        this.lastScore = CODEX.archeryClampScore(score);
        this.lastReward = res.reward;
        this.lastGained = res.gained || [];
        // 刷新面板读回真实账本（发奖失败/联机时 best 也可能被刷新，重读最稳）
        this.state = P.archeryTrialState(opts && opts.day);
        this.phase = 'over';
        this.drawIdle();
        return res;
      },
      // ---------- 绘制 ----------
      drawIdle: function () {
        if (!this.ctx) return;
        this.clearSky();
      },
      clearSky: function () {
        var c = this.ctx;
        if (!c) return;
        c.clearRect(0, 0, this.cssW || 0, this.cssH || 0);
        // 天穹网格：极淡冷灰，给飞鸟一点速度参照，不用紫
        c.save();
        c.strokeStyle = 'rgba(155,163,175,0.06)';
        c.lineWidth = 1;
        var stepX = Math.max(40, (this.cssW || 0) / 8);
        for (var x = 0; x < (this.cssW || 0); x += stepX) {
          c.beginPath(); c.moveTo(x, 0); c.lineTo(x, this.cssH || 0); c.stroke();
        }
        c.restore();
      },
      draw: function () {
        if (!this.ctx) return;
        this.clearSky();
        for (var i = 0; i < this.birds.length; i++) {
          var b = this.birds[i];
          if (b.alive) this.drawCrow(b);
        }
      },
      // 几何绘制一只金乌：琥珀金身 + 振翅 + 火冠（火冠金乌偏亮）
      drawCrow: function (b) {
        var c = this.ctx;
        var wing = Math.sin(b.flap) * 7;
        var body = b.perfect ? '#f4c455' : '#dfa426';
        var edge = b.perfect ? '#f6e0a0' : '#8a6415';
        c.save();
        c.translate(b.x, b.y);
        // 尾羽
        c.strokeStyle = edge; c.lineWidth = 2;
        c.beginPath(); c.moveTo(-b.r, 0); c.lineTo(-b.r - 9, -4); c.moveTo(-b.r, 0); c.lineTo(-b.r - 9, 4); c.stroke();
        // 双翼（上下振翅）
        c.fillStyle = body;
        c.beginPath(); c.moveTo(0, 0); c.lineTo(-4, -b.r - wing); c.lineTo(6, -3); c.closePath(); c.fill();
        c.beginPath(); c.moveTo(0, 0); c.lineTo(-4, b.r + wing); c.lineTo(6, 3); c.closePath(); c.fill();
        // 身体
        c.fillStyle = body;
        c.beginPath(); c.ellipse(0, 0, b.r, b.r * 0.62, 0, 0, 6.28); c.fill();
        // 喙（朝左，飞向左）
        c.fillStyle = edge;
        c.beginPath(); c.moveTo(-b.r, -2); c.lineTo(-b.r - 7, 0); c.lineTo(-b.r, 2); c.closePath(); c.fill();
        // 眼
        c.fillStyle = '#2a1c08';
        c.beginPath(); c.arc(-3, -2, 1.6, 0, 6.28); c.fill();
        // 火冠金乌：额前三道火苗，明显区分、偏亮
        if (b.perfect) {
          c.strokeStyle = '#f6e0a0'; c.lineWidth = 2;
          for (var k = -1; k <= 1; k++) {
            c.beginPath();
            c.moveTo(k * 4, -b.r * 0.5);
            c.lineTo(k * 4 + 2, -b.r - 8);
            c.stroke();
          }
        }
        c.restore();
      },
      goBack: function () {
        var ref = document.referrer || '';
        var sameSite = ref.indexOf(window.location.origin) === 0;
        if (sameSite && window.history.length > 1) {
          window.history.back();
          return;
        }
        window.location.replace('/lobby');
      }
    }
  }).mount('#app');
})();
