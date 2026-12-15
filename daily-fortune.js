/* Daily symbolic reading: stable per natal chart and Beijing date, not a forecast guarantee. */
(function(root) {
  const deck = [
    ['愚者','新的尝试、未知与好奇心成为主题。'],
    ['魔术师','主动表达与运用已有资源成为主题。'],
    ['女祭司','观察细节、内在感受与尚未明朗的信息成为主题。'],
    ['皇后','照顾、享受与关系中的温暖成为主题。'],
    ['皇帝','秩序、责任与界限成为主题。'],
    ['教皇','学习、传统与向有经验者请教成为主题。'],
    ['恋人','关系、合作与价值选择成为主题。'],
    ['战车','推进目标、协调分歧与行动成为主题。'],
    ['力量','耐心、温和表达与自我调节成为主题。'],
    ['隐士','独处、梳理思路与深入探索成为主题。'],
    ['命运之轮','节奏变化与偶然机会成为主题。'],
    ['正义','权衡、规则与结果的公平成为主题。'],
    ['倒吊人','等待、换位思考与重新理解成为主题。'],
    ['死神','告别旧阶段、转变与更新成为主题，不代表死亡。'],
    ['节制','协调节奏、平衡分配与循序渐进成为主题。'],
    ['恶魔','欲望、依赖与难以放下的习惯成为主题。'],
    ['高塔','旧有认知被打破与重新调整成为主题，不代表灾难。'],
    ['星星','希望、恢复与重新建立信心成为主题。'],
    ['月亮','不确定、想象与感受成为主题。'],
    ['太阳','坦诚表达、活力与分享成为主题。'],
    ['审判','复盘、回应与重新出发成为主题。'],
    ['世界','阶段完成、整合与连接成为主题。']
  ];
  function draw(identity, day) {
    let hash = 2166136261;
    for (const char of 'tarot-major-v1|'+identity+'|'+day) hash = Math.imul(hash ^ char.charCodeAt(0),16777619) >>> 0;
    const index = hash % deck.length;
    return {index, name:deck[index][0], meaning:deck[index][1], day};
  }
  function signals(data) {
    const out=[];
    const stars=new Set(data.stars);
    if(data.lu || data.ghost || data.strongWealth) out.push('财运不错，收入或资源机会的信号较明显。');
    const rules=[
      [['元辰'],'容易被人情或事务拖累。'],
      [['天德贵人','月德贵人','天乙贵人'],'运气较好，遇到困难有缓解、逢凶化吉的倾向。'],
      [['驿马'],'可能发生与车辆、交通或出行有关的事情。'],
      [['天厨贵人'],'有口福，可能出现聚餐或美食。'],
      [['将星'],'可能涉及领导、管理要求或公检法相关事务；不代表一定有人找事。'],
      [['羊刃'],'传统象意提示磕碰或受伤倾向，并不代表一定受伤。'],
      [['太极贵人'],'可能接触玄学或相关话题。'],
      [['国印贵人'],'容易出现出门办事的安排。'],
      [['桃花'],'异性缘和社交吸引力较强。'],
      [['灾煞','劫煞'],'事情可能不顺或出现小波折。'],
      [['金舆'],'可能收到钱款、礼物，或有赠与他人的往来。']
    ];
    for(const [names,text] of rules) if(names.some(name=>stars.has(name)))out.push(text);
    if(data.indirectSealMany || data.owlFood)out.push('偏印或枭神夺食相关信号较明显，容易不开心、想得多。');
    if(data.robWealthMany)out.push('劫财信号较多，容易破财或增加消费。');
    return out;
  }
  root.MyFateDaily={draw,signals};
})(typeof window==='undefined'?globalThis:window);
