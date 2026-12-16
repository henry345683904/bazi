/* Append a new annual/monthly entry; never silently reuse another year's month. */
(function(root) {
  const entries = [{
    id:'2026-gengzi-LMRqTP1mGXU',
    yearPillar:'丙午', monthPillar:'庚子',
    source:{videoId:'LMRqTP1mGXU',title:'庚子月运势｜2026.12.7-2027.1.7｜十天干日主运势｜丙午年',
      status:'transcript-imported',coverage:'full-video',language:'zh',
      note:'经完整字幕提炼；字幕有零散误识别，省略含混语句。视频为五组日主合讲。按网站实际交节时间启用，不按标题日期延长。'},
    groups:[
      {stems:['甲','乙'],start:72, sections:[
        {label:'工作',text:'对监督、批评或薪酬安排容易不满，与领导、客户或家人沟通时可能顶撞；不合理的事情容易引发争执，但也有长辈或资源帮助。'},
        {label:'钱财',text:'判断反复和临时维修容易带来额外开销，也可能为按摩、理疗或身体问题花钱。'},
        {label:'感情',text:'对关系容易反复犹豫，有想法却不容易开口；已有伴侣时，情绪化表达可能引起争吵。'}
      ]},
      {stems:['丙','丁'],start:311,sections:[
        {label:'工作',text:'单位或人员调整带来工作重新分配，领导出差或变动可能使任务临时转交；沟通、交接和客户投诉是本月重点。'},
        {label:'钱财',text:'收益往往伴随流程和责任压力，购物欲、冲动消费及面子开销增加。'},
        {label:'感情',text:'有伴侣者可能因回乡或出差短暂分开；单身女性接触机会存在但稳定性不足，单身男性可能遇到竞争者。'},
        {label:'状态',text:'家人尤其伴侣可能有身体不适；自身容易睡不好，血压、心脏及泌尿系统方面可能出现不适。'}
      ],conditions:[
        {when:{strength:'strong'},label:'身强条件',text:'身强且喜金水时，机会比上半年改善，但仍伴随调整和奔波。'},
        {when:{strength:'weak'},label:'身弱条件',text:'身弱时，同事与客户之间的摩擦、负担和临时要求更值得留意。'},
        {when:{stem:'丙'},label:'丙火补充',text:'可能出现单位福利、购物卡、礼物或其他额外收获。'},
        {when:{stem:'丁'},label:'丁火补充',text:'经营竞争、恶意差评或投诉的压力较明显，钱款也可能来去较快。'}
      ]},
      {stems:['戊','己'],start:512,sections:[
        {label:'工作',text:'脑力、手艺和实际劳动更容易获得认可，但家庭琐事可能占用精力、影响工作安排。'},
        {label:'钱财',text:'可能有盈利却错过更好机会；房屋、装修、长辈及吃喝体验的开销增加，进账和支出同时放大。'},
        {label:'感情',text:'有伴侣者容易因钱财、家庭小事或急躁说话争执；单身女性的机会来去较快，单身男性想得多、行动较慢。'}
      ],conditions:[
        {when:{strength:'strong'},label:'身强条件',text:'身强戊己土在食伤生财条件下，财路较前期改善。'},
        {when:{stem:'己'},label:'己土补充',text:'偏财相关想法增加，投资意愿更强，但可能因判断或时机问题少赚。'}
      ]},
      {stems:['庚','辛'],start:688,sections:[
        {label:'工作',text:'同伴、搭档或合作机会增加，同时仍有压力和抱怨，可能产生换岗、跳槽或休息的念头；子女事务可能牵动工作节奏。'},
        {label:'钱财',text:'收入可能来自共同合作；吃喝娱乐、交通奔波及按心情购物的支出增加。'},
        {label:'感情',text:'有伴侣者可能短暂聚少离多，也容易因细节互相挑剔；单身女性标准提高，单身男性有动力但态度容易不够稳定。'}
      ],conditions:[
        {when:{strength:'strong'},label:'身强条件',text:'身强时，从前一个月起财路逐渐打开，合作赚钱的机会增加。'}
      ]},
      {stems:['壬','癸'],start:820,sections:[
        {label:'工作',text:'容易找人办事、维修家电水电或处理手续，琐事、奔波和钱财合同问题增加；粗心差错可能引来投诉。'},
        {label:'开销',text:'可能购置或更换大件、支付维修费用、请人帮忙，家庭支出较大。'},
        {label:'感情',text:'有伴侣者可能因钱起争执或见面减少；单身者容易为异性花钱，男性还可能遇到竞争者。'},
        {label:'状态',text:'奔波和琐事容易消耗精力，可能疲劳、睡不好，出现感冒、发热、喉咙不舒服、上火或便秘。'}
      ],conditions:[
        {when:{strength:'weak'},label:'身弱条件',text:'印比帮助较明显，可能有人协助解决问题，但办事与琐碎事务仍需花钱和精力。'},
        {when:{strength:'strong'},label:'身强条件',text:'金水月份的赚钱表现相对偏弱，学习、置换物品与处理家庭事务更突出。'}
      ]}
    ]
  }];
  function resolve(year,month,stem,strength) {
    const entry=entries.find(e=>e.yearPillar===year && e.monthPillar===month && e.source.status==='transcript-imported');
    const group=entry?.groups.find(g=>g.stems.includes(stem));
    if(!group)return null;
    const category=['偏旺','从强','从旺','身强','强','偏强'].includes(strength)?'strong':
      ['偏弱','从弱','身弱','弱'].includes(strength)?'weak':'balanced';
    const sections=[...group.sections,...(group.conditions||[]).filter(rule=>
      (!rule.when.stem || rule.when.stem===stem)&&(!rule.when.strength || rule.when.strength===category))];
    return {entry,group,sections,category};
  }
  root.MyFateMonthlyVideo={entries,resolve};
})(typeof window==='undefined'?globalThis:window);
