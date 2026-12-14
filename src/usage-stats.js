(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.YahUsage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // DeepSeek V4.1 Flash official API prices (USD per 1M tokens).
  // https://api-docs.deepseek.com/quick_start/pricing
  // Peak: weekdays 01:00-04:00 and 06:00-10:00 UTC.
  // Off-peak: everything else, including weekends.
  const RATES = {
    peak: { hit: 0.006, miss: 0.3, output: 1.2 },
    offPeak: { hit: 0.003, miss: 0.15, output: 0.6 },
  };
  const MODEL = 'DeepSeek V4.1 Flash';

  function number(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function isPeak(at) {
    const date = new Date(Number(at) || Date.now());
    const day = date.getUTCDay();
    if (day === 0 || day === 6) return false;
    const hour = date.getUTCHours() + date.getUTCMinutes() / 60;
    return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
  }

  function normalize(metrics) {
    if (!metrics || typeof metrics !== 'object') return null;
    const hit = number(metrics.hit);
    const miss = number(metrics.miss);
    const output = number(metrics.output);
    const durationMs = number(metrics.durationMs);
    const finishedAt = number(metrics.finishedAt);
    const firstTokenMs =
      number(metrics.firstThinkingMs) || number(metrics.firstContentMs);
    const thinkingTps = number(metrics.thinkingTps);
    const outputTps = number(metrics.outputTps);
    let startedAt = number(metrics.startedAt);
    if (!startedAt && finishedAt && durationMs) {
      startedAt = finishedAt - durationMs;
    }
    if (!hit && !miss && !output && !durationMs && !finishedAt) return null;
    return {
      hit,
      miss,
      output,
      input: hit + miss,
      durationMs,
      startedAt,
      finishedAt,
      firstTokenMs,
      thinkingTps,
      outputTps,
      // Historical rounds do not carry request timestamps. Their price is
      // estimated with the current peak/off-peak window.
      estimatedPrice: !startedAt && !finishedAt,
    };
  }

  function priceFor(round) {
    if (!round) return null;
    const at = round.startedAt || round.finishedAt || Date.now();
    const peak = isPeak(at);
    const rates = peak ? RATES.peak : RATES.offPeak;
    const cost =
      (round.hit / 1_000_000) * rates.hit +
      (round.miss / 1_000_000) * rates.miss +
      (round.output / 1_000_000) * rates.output;
    return {
      at,
      peak,
      rates,
      cost,
      estimated: round.estimatedPrice,
    };
  }

  function formatTokens(value) {
    const tokens = number(value);
    if (tokens >= 1_000_000) {
      return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;
    }
    if (tokens >= 1000) {
      return `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    }
    return String(Math.round(tokens));
  }

  function formatExact(value) {
    return Math.round(number(value)).toLocaleString('en-US');
  }

  function formatDuration(value) {
    const ms = number(value);
    if (!ms) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
    const minutes = Math.floor(ms / 60_000);
    const seconds = Math.round((ms % 60_000) / 1000);
    return `${minutes}m${String(seconds).padStart(2, '0')}s`;
  }

  function formatTps(value) {
    const tps = Number(value) || 0;
    if (!tps) return '';
    if (tps >= 100) return tps.toFixed(0);
    if (tps >= 10) return tps.toFixed(1);
    return tps.toFixed(2);
  }

  function formatRate(round) {
    if (!round || !round.input) return '';
    const percent = (round.hit / round.input) * 100;
    if (percent >= 99.95) return '100%';
    return `${percent.toFixed(1)}%`;
  }

  function formatCost(value, estimated) {
    const cost = Number(value) || 0;
    if (cost <= 0) return '$0';
    let text;
    if (cost < 0.000001) text = '<$0.000001';
    else if (cost < 0.001) text = `$${cost.toFixed(6)}`;
    else if (cost < 0.01) text = `$${cost.toFixed(4)}`;
    else if (cost < 1) text = `$${cost.toFixed(3)}`;
    else text = `$${cost.toFixed(2)}`;
    return estimated ? `≈${text}` : text;
  }

  function priceNote(price) {
    if (!price) return '';
    const kind = price.estimated
      ? '按时段估算'
      : price.peak
        ? '高峰价'
        : '空闲价';
    return `${MODEL} 官方 API 价格（${kind}）：缓存命中 $${price.rates.hit.toFixed(
      3
    )}/M，未命中 $${price.rates.miss.toFixed(3)}/M，输出 $${price.rates.output.toFixed(
      3
    )}/M`;
  }

  function summary(round, price, options) {
    if (!round) return '';
    const parts = [];
    if (options && options.tool) {
      const toolTime = formatDuration(options.durationMs);
      if (toolTime) parts.push(`工具耗时 ${toolTime}`);
      const modelTime = formatDuration(round.durationMs);
      if (modelTime) parts.push(`模型请求 ${modelTime}`);
    } else {
      const time = formatDuration(options?.durationMs || round.durationMs);
      if (time) parts.push(`使用时间 ${time}`);
    }
    if (round.firstTokenMs) {
      parts.push(`首字延迟 ${formatDuration(round.firstTokenMs)}`);
    }
    if (round.thinkingTps) {
      parts.push(`思考速度 ${formatTps(round.thinkingTps)} tok/s`);
    }
    if (round.outputTps) {
      parts.push(`输出速度 ${formatTps(round.outputTps)} tok/s`);
    }
    if (round.input) {
      parts.push(
        `输入 ${formatExact(round.input)} tokens（命中 ${formatExact(
          round.hit
        )} / 未命中 ${formatExact(round.miss)}）`
      );
    }
    if (round.output) parts.push(`输出 ${formatExact(round.output)} tokens`);
    const rate = formatRate(round);
    if (rate) parts.push(`命中率 ${rate}`);
    if (price) parts.push(`价格 ${formatCost(price.cost, price.estimated)}`);
    const note = priceNote(price);
    if (note) parts.push(note);
    return parts.join(' · ');
  }

  function item(label, value, className) {
    const node = document.createElement('span');
    node.className = `block-stat${className ? ` ${className}` : ''}`;
    if (label) {
      const key = document.createElement('span');
      key.className = 'block-stat-label';
      key.textContent = label;
      node.append(key);
    }
    const text = document.createElement('span');
    text.className = 'block-stat-value';
    text.textContent = value;
    node.append(text);
    return node;
  }

  function create(metrics, options = {}) {
    const round = normalize(metrics);
    if (!round) return null;
    const node = document.createElement('div');
    node.className = 'block-stats';
    if (options.className) {
      for (const name of String(options.className).split(/\s+/)) {
        if (name) node.classList.add(name);
      }
    }
    if (options.round !== undefined && options.round !== null) {
      node.dataset.round = String(options.round);
    }
    update(node, metrics, options);
    return node;
  }

  function update(node, metrics, options = {}) {
    if (!node) return;
    const round = normalize(metrics);
    node.replaceChildren();
    if (!round) {
      node.hidden = true;
      return;
    }
    node.hidden = false;
    const price = round.input || round.output ? priceFor(round) : null;
    const toolDuration = options.tool ? number(options.durationMs) : 0;
    const duration = number(options.durationMs) || round.durationMs;
    if (options.tool) {
      const toolTime = formatDuration(toolDuration);
      if (toolTime) node.append(item('工具', toolTime));
      const modelTime = formatDuration(round.durationMs);
      if (modelTime) node.append(item('模型', modelTime));
    } else if (duration) {
      node.append(item('耗时', formatDuration(duration)));
    }
    if (round.firstTokenMs) {
      node.append(item('首字', formatDuration(round.firstTokenMs)));
    }
    if (round.thinkingTps) {
      node.append(
        item('思考速度', `${formatTps(round.thinkingTps)} tok/s`)
      );
    }
    if (round.outputTps) {
      node.append(
        item('输出速度', `${formatTps(round.outputTps)} tok/s`)
      );
    }
    if (round.input) {
      node.append(item('输入', formatTokens(round.input)));
      node.append(item('命中', formatTokens(round.hit)));
      node.append(item('未命中', formatTokens(round.miss)));
    }
    if (round.output) node.append(item('输出', formatTokens(round.output)));
    const rate = formatRate(round);
    if (rate) node.append(item('命中率', rate));
    if (price) {
      node.append(
        item('价格', formatCost(price.cost, price.estimated), 'block-stat-cost')
      );
    }
    const text = summary(round, price, {
      ...options,
      durationMs: options.tool ? toolDuration : duration,
    });
    node.title = text;
    node.setAttribute('aria-label', text);
  }

  return {
    RATES,
    isPeak,
    normalize,
    priceFor,
    formatTokens,
    formatDuration,
    formatTps,
    formatCost,
    formatRate,
    priceNote,
    summary,
    create,
    update,
  };
});
