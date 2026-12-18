(function () {
  "use strict";
  let context = null;
  let active = false;
  const positions = [[1,4],[1,3],[1,2],[1,1],[2,1],[3,1],[4,1],[4,2],[4,3],[4,4],[3,4],[2,4]];
  const themes = {命宫:"性格与做事方式",兄弟:"兄弟姐妹和平辈互助",夫妻:"婚恋、伴侣相处",子女:"子女互动与培养",财帛:"收入、开销和积累",疾厄:"身心状态与生活节律",迁移:"出行与外地发展",仆役:"朋友、合作和团队",交友:"朋友、合作和团队",官禄:"事业方向与职位发展",田宅:"居住、房产与家庭资产",福德:"精神满足与休闲",父母:"父母长辈和家庭支持"};
  const traits = {紫微:"重统筹和主导",天机:"善规划应变，想法易反复",太阳:"愿意承担和付出",武曲:"重执行与实际回报",天同:"重舒适和气",廉贞:"重原则与人际边界",天府:"重稳定和资源管理",太阴:"细腻谨慎，重安全感",贪狼:"善社交，兴趣广",巨门:"善表达辨析，也易有言语分歧",天相:"重协调、公平和规则",天梁:"重照顾、责任与经验",七杀:"果断独立，重突破",破军:"倾向改变旧安排"};
  function showPalace(chart,index,selectedStar=null) {
    const palace=chart.palaces[index];
    let dialog=document.getElementById("ziweiPalaceDialog");
    if(!dialog){
      dialog=document.createElement("dialog");dialog.id="ziweiPalaceDialog";
      dialog.setAttribute("aria-labelledby","ziweiPalaceTitle");
      dialog.innerHTML='<header><h3 id="ziweiPalaceTitle"></h3><button type="button" aria-label="关闭宫位详情">×</button></header><div class="ziwei-palace-detail"></div>';
      dialog.querySelector("button").addEventListener("click",()=>dialog.close());
      dialog.addEventListener("click",event=>{const r=dialog.getBoundingClientRect();if(event.target===dialog&&(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom))dialog.close();});
      document.body.append(dialog);
    }
    document.getElementById("ziweiPalaceTitle").textContent=palace.name+"宫 · "+palace.heavenlyStem+palace.earthlyBranch;
    const body=dialog.querySelector(".ziwei-palace-detail");body.replaceChildren();
    const add=(title,text)=>{const section=document.createElement("section"),h=document.createElement("h4"),p=document.createElement("p");h.textContent=title;p.textContent=text;section.append(h,p);body.append(section);};
    const format=stars=>stars.map(s=>s.name+(s.brightness?`（${s.brightness}）`:"")+(s.mutagen?`·化${s.mutagen}`:"")).join("、")||"无";
    const opposite=chart.palaces[(index+6)%12];
    const main=palace.majorStars.length?palace.majorStars:opposite.majorStars;
    add("宫位主题",themes[palace.name]||"本宫对应的人事主题");
    add("本宫分析",`${palace.majorStars.length?"本宫主星":"本宫无主星，参照对宫"+opposite.name}：${format(main)}。${main.map(s=>traits[s.name]).filter(Boolean).join("；")}。`);
    const all=[...palace.majorStars,...palace.minorStars,...palace.adjectiveStars];
    const changes={禄:"资源与获得感增加",权:"主导权与责任增加",科:"学习、名声与认可",忌:"挂心、反复与阻滞"};
    if(selectedStar){
      body.replaceChildren();
      document.getElementById("ziweiPalaceTitle").textContent=`${selectedStar.name}化${selectedStar.mutagen} · ${palace.name}宫`;
      add("四化含义",changes[selectedStar.mutagen]||"该星主题加强");
      add("落宫分析",`${selectedStar.name}化${selectedStar.mutagen}落在${palace.name}宫，重点作用于${themes[palace.name]||"本宫主题"}。${traits[selectedStar.name]||""}`);
      add("星曜状态",`${selectedStar.name}${selectedStar.brightness?` · ${selectedStar.brightness}`:""}；生年四化，不等同于今年流年四化。`);
      dialog.showModal();return;
    }
    const transformed=all.filter(s=>s.mutagen).map(s=>`${s.name}化${s.mutagen}：${changes[s.mutagen]||"该星主题加强"}`);
    if(transformed.length)add("四化重点",transformed.join("；")+"。");
    const help=all.filter(s=>["左辅","右弼","天魁","天钺","文昌","文曲","禄存"].includes(s.name));
    const pressure=all.filter(s=>["擎羊","陀罗","火星","铃星","地空","地劫"].includes(s.name));
    add("助力与压力",[help.length?`${format(help)}同宫，协助、资源或学习表达主题增加`:"",pressure.length?`${format(pressure)}同宫，推进中易有急躁、反复或资源损耗`:"",!help.length&&!pressure.length?"本宫未见所列主要辅弼与六煞，继续参看会照宫位":""].filter(Boolean).join("；")+"。");
    add("星曜详情",`主星：${format(palace.majorStars)}\n辅星：${format(palace.minorStars)}\n杂曜：${format(palace.adjectiveStars)}`);
    add("三方四正",[0,4,8,6].map(offset=>{const p=chart.palaces[(index+offset)%12];return `${offset===0?"本宫":offset===6?"对宫":"三合"}·${p.name}：${format(p.majorStars)}`;}).join("\n"));
    add("大限与小限",`大限：${palace.decadal.range.join("–")}岁\n小限：${palace.ages.join("、")}岁\n十二长生：${palace.changsheng12}${palace.isBodyPalace?"\n身宫在此，后天投入集中于本宫主题":""}`);
    dialog.showModal();
  }
  function refresh(ctx) {
    context = ctx;
    if (active) render();
  }
  function annualSections(chart,date) {
    const horoscope=chart.horoscope(`${date.getFullYear()}-${date.getMonth()+1}-${date.getDate()}`);
    const year=horoscope.yearly,decadal=horoscope.decadal;
    const changes=["禄","权","科","忌"];
    const meanings=["资源、收入或支持增加","职责、决策和主导任务增加","学习、文件、名声与认可增加","挂心、反复、阻力与支出增加"];
    const events={
      命宫:"个人方向、身份角色和生活安排成为今年的重心",
      兄弟:"与兄弟姐妹、同辈之间的联系、分工和往来增加",
      夫妻:"伴侣沟通、关系定位和共同安排成为重点",
      子女:"子女的学习、照顾和后续计划占用更多精力",
      财帛:"收入来源、结算回款、消费和积累安排更受关注",
      疾厄:"作息、身心负担与恢复节律成为关注主题",
      迁移:"出行、异地往来、换环境和对外接触增多",
      仆役:"朋友、客户、合作伙伴和团队分工有变化",
      交友:"朋友、客户、合作伙伴和团队分工有变化",
      官禄:"岗位职责、项目推进和职业方向成为重点",
      田宅:"居住安排、家庭开销和房产事务更受关注",
      福德:"休闲、睡眠、情绪和精神满足感成为重点",
      父母:"与父母长辈的联系，以及家庭支持、文件事务增加"
    };
    const sections=[{title:`${date.getFullYear()}年 · ${year.heavenlyStem}${year.earthlyBranch}流年`,text:`${context?.state.name||"命主"} · ${horoscope.age.nominalAge||horoscope.age}岁\n流年命宫落本命${chart.palaces[year.index].name}宫；大限命宫落本命${chart.palaces[decadal.index].name}宫。以下为年度命理主题，不表示事件必然发生。`}];
    sections.push({title:"今年四化重点",text:year.mutagen.map((name,i)=>{
      const p=chart.palaces.find(p=>[...p.majorStars,...p.minorStars].some(s=>s.name===name));
      return `${name}化${changes[i]}：${meanings[i]}${p?`，落本命${p.name}宫／流年${year.palaceNames[p.index]}宫，涉及${themes[year.palaceNames[p.index]]||"本宫主题"}`:""}`;
    }).join("\n")});
    for(const name of ["命宫","财帛","官禄","夫妻","疾厄","父母","兄弟","子女","迁移","仆役","田宅","福德"]){
      const index=year.palaceNames.indexOf(name);if(index<0)continue;
      const p=chart.palaces[index],opposite=chart.palaces[(index+6)%12];
      const main=p.majorStars.length?p.majorStars:opposite.majorStars;
      const transformations=year.mutagen.flatMap((star,i)=>[...p.majorStars,...p.minorStars].some(s=>s.name===star)?[`${star}化${changes[i]}，${meanings[i]}`]:[]);
      const annualStars=year.stars[index]||[];
      const support=annualStars.filter(s=>["soft","lucun","flower"].includes(s.type)).map(s=>s.name);
      const pressure=annualStars.filter(s=>s.type==="tough").map(s=>s.name);
      const surrounding=[0,4,8,6].map(offset=>chart.palaces[(index+offset)%12]);
      const crossSignals=[];
      [year,decadal].forEach((layer,layerIndex)=>{
        layer.mutagen.forEach((star,changeIndex)=>{
          surrounding.forEach((source,position)=>{
            if([...source.majorStars,...source.minorStars].some(s=>s.name===star)){
              crossSignals.push(`${layerIndex===0?"流年":"大限"}${star}化${changes[changeIndex]}${position===0?"入本宫":position===3?"从对宫会照":"从三合宫会照"}：${meanings[changeIndex]}`);
            }
          });
        });
      });
      const lines=[`${events[name]}。`,`流年${name}落本命${p.name}宫：${main.length?main.map(s=>s.name).join("、"):"无主星"}；${main.map(s=>traits[s.name]).filter(Boolean).join("；")}。`,
        ...transformations.map(text=>text+"。"),
        ...Array.from(new Set(crossSignals)).map(text=>text+"。"),
        support.length?`${support.join("、")}会入，协助、资源或人际机会增多。`:"",
        pressure.length?`${pressure.join("、")}会入，推进时更易有反复、急躁或额外耗费。`:"",
        `大限在此的宫位为${decadal.palaceNames[index]}，今年${themes[name]||name}与长期的${themes[decadal.palaceNames[index]]||decadal.palaceNames[index]}互相牵动。`];
      if(name==="疾厄")lines.push("健康项只描述身心关注主题，不根据命盘断定具体疾病。");
      sections.push({title:`今年${name==="命宫"?"整体走势":name+"主题"}`,text:lines.filter(Boolean).join("\n")});
    }
    return sections;
  }
  function showAnnual(chart,selectedYear=new Date().getFullYear()) {
    showPalace(chart,chart.palaces.findIndex(p=>p.name==="命宫"));
    const date=new Date(selectedYear,6,1,12);
    document.getElementById("ziweiPalaceTitle").textContent=`${date.getFullYear()}年紫微流年分析`;
    const body=document.querySelector("#ziweiPalaceDialog .ziwei-palace-detail");body.replaceChildren();
    const toolbar=document.createElement("div");toolbar.className="ziwei-year-controls";
    const select=document.createElement("select");select.setAttribute("aria-label","选择紫微流年年份");
    const birthYear=Number(chart.solarDate.split("-")[0]);
    for(let year=birthYear;year<=birthYear+100;year++){
      const option=document.createElement("option");option.value=year;option.textContent=`${year}年`;option.selected=year===selectedYear;select.append(option);
    }
    const shift=delta=>{const year=selectedYear+delta;if(year>=birthYear&&year<=birthYear+100){document.getElementById("ziweiPalaceDialog").close();showAnnual(chart,year);}};
    for(const [label,delta] of [["上一年",-1],["下一年",1]]){
      const button=document.createElement("button");button.type="button";button.textContent=delta<0?"‹":"›";button.setAttribute("aria-label",label);button.addEventListener("click",()=>shift(delta));
      if(delta<0)toolbar.append(button,select);else toolbar.append(button);
    }
    select.addEventListener("change",()=>{document.getElementById("ziweiPalaceDialog").close();showAnnual(chart,Number(select.value));});
    body.append(toolbar);
    annualSections(chart,date).forEach(item=>{
      const section=document.createElement("section"),h=document.createElement("h4"),p=document.createElement("p");
      h.textContent=item.title;p.textContent=item.text;section.append(h,p);body.append(section);
    });
    document.getElementById("ziweiPalaceDialog").scrollTop=0;
  }
  function fitChart() {
    const host=document.getElementById("ziweiChart");
    if(!host||!active)return;
    const top=host.getBoundingClientRect().top+window.scrollY;
    host.style.height=`${Math.max(320,window.innerHeight-top-88)}px`;
  }
  window.addEventListener("resize",fitChart);
  function build(ctx) {
    const date=ctx.birthDate,hour=date.getHours();
    return window.iztro.astro.bySolar(`${date.getFullYear()}-${date.getMonth()+1}-${date.getDate()}`,hour===23?12:Math.floor((hour+1)/2),ctx.state.gender,true,"zh-CN");
  }
  function analyze(ctx,question) {
    const chart=build(ctx);
    const query=String(question||"");
    if(/今年|明年|去年|后年|流年|年度|每年|(?:19|20|21)\d{2}/.test(query)){
      const explicit=query.match(/(?:19|20|21)\d{2}/);
      const year=explicit?Number(explicit[0]):new Date().getFullYear()+(/后年/.test(query)?2:/明年/.test(query)?1:/去年/.test(query)?-1:0);
      return `${ctx.state.name||"命主"} · 紫微年度分析\n\n`+annualSections(chart,new Date(year,6,1,12)).map(item=>item.title+"\n"+item.text).join("\n\n");
    }
    const names=query.includes("财")?["财帛","田宅"]: /感情|婚|夫妻/.test(query)?["夫妻","福德"]: /事业|工作|官禄/.test(query)?["官禄","迁移"]: /健康|疾厄/.test(query)?["疾厄"]:Object.keys(themes).filter(name=>query.includes(name));
    const selected=names.length?names:["命宫","财帛","官禄","夫妻"];
    const palaces=chart.palaces.filter(p=>selected.includes(p.name));
    const format=stars=>stars.map(s=>s.name+(s.brightness?`（${s.brightness}）`:"")+(s.mutagen?`化${s.mutagen}`:"")).join("、")||"无主星";
    return `${ctx.state.name||"命主"} · 紫微斗数\n${chart.solarDate} · ${chart.time} · ${chart.gender}\n${chart.fiveElementsClass} · 命主${chart.soul} · 身主${chart.body}\n\n`+palaces.map(p=>{
      const main=p.majorStars.length?p.majorStars:chart.palaces[(p.index+6)%12].majorStars;
      return `${p.name}宫 · ${p.heavenlyStem}${p.earthlyBranch}\n${p.majorStars.length?"主星":"借对宫"}：${format(main)}。\n${themes[p.name]}：${main.map(s=>traits[s.name]).filter(Boolean).join("；")}。\n三方四正：${[4,8,6].map(offset=>{const other=chart.palaces[(p.index+offset)%12];return `${other.name}宫${format(other.majorStars)}`;}).join("；")}。`;
    }).join("\n\n")+"\n\n生年四化\n"+chart.palaces.flatMap(p=>[...p.majorStars,...p.minorStars].filter(s=>s.mutagen).map(s=>`${s.name}化${s.mutagen}在${p.name}宫`)).join("；")+"。";
  }
  function render() {
    const host = document.getElementById("ziweiChart");
    host.replaceChildren();
    try {
      if (!window.iztro?.astro || !context) throw new Error("排盘组件未加载，请刷新重试");
      const chart = build(context);
      const center = document.createElement("div");
      center.className = "ziwei-center";
      center.tabIndex=0;center.setAttribute("role","button");
      center.setAttribute("aria-label","查看今年紫微流年分析");center.setAttribute("aria-haspopup","dialog");
      center.addEventListener("click",()=>showAnnual(chart));
      center.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();showAnnual(chart);}});
      for (const text of ["紫微斗数", context.state.name || "命主",
        `${chart.gender} · ${chart.fiveElementsClass}`, chart.solarDate,
        chart.lunarDate, `${chart.time} ${chart.timeRange}`,
        `命主 ${chart.soul} · 身主 ${chart.body}`,`${new Date().getFullYear()}年运势 ›`]) {
        const line = document.createElement("div"); line.textContent = text; center.append(line);
      }
      host.append(center);
      chart.palaces.forEach((palace,index) => {
        const cell = document.createElement("section");
        cell.className = "ziwei-palace";
        cell.tabIndex=0;cell.setAttribute("role","button");
        cell.setAttribute("aria-label",palace.name+"宫详情与分析");
        cell.setAttribute("aria-haspopup","dialog");
        cell.addEventListener("click",()=>showPalace(chart,index));
        cell.addEventListener("keydown",event=>{if(event.target===cell&&(event.key==="Enter"||event.key===" ")){event.preventDefault();showPalace(chart,index);}});
        cell.style.gridColumn = positions[index][0];
        cell.style.gridRow = positions[index][1];
        const title = document.createElement("h3");
        title.textContent = palace.name + (palace.isBodyPalace ? " · 身" : "");
        cell.append(title);
        const stars = document.createElement("div"); stars.className = "ziwei-stars";
        [...palace.majorStars,...palace.minorStars,...palace.adjectiveStars].forEach(star => {
          const item = document.createElement("span");
          item.className = palace.majorStars.includes(star) ? "ziwei-major" : "";
          if(!palace.majorStars.includes(star)&&!star.mutagen)item.classList.add("ziwei-secondary");
          const label=document.createElement("span");
          label.className="ziwei-star-name";label.textContent=star.name;
          item.append(label);
          if(star.brightness){
            const brightness=document.createElement("small");
            brightness.className="ziwei-brightness";brightness.textContent=star.brightness;item.append(brightness);
          }
          if(star.mutagen){
            const badge=document.createElement("button");badge.type="button";
            badge.className="ziwei-mutagen";badge.dataset.kind=star.mutagen;
            badge.textContent=`化${star.mutagen}`;badge.setAttribute("aria-label",`${star.name}化${star.mutagen}解释`);
            badge.addEventListener("click",event=>{event.stopPropagation();showPalace(chart,index,star);});
            item.append(badge);
          }
          stars.append(item);
        });
        if (!palace.majorStars.length) {
          const empty = document.createElement("span"); empty.textContent = "无主星"; stars.prepend(empty);
        }
        const extra=document.createElement("small");
        extra.className="ziwei-extra-count";
        extra.textContent=`辅杂曜${[...palace.minorStars,...palace.adjectiveStars].filter(star=>!star.mutagen).length}`;
        stars.append(extra);
        cell.append(stars);
        const footer = document.createElement("div"); footer.className = "ziwei-palace-footer";
        for(const text of [`${palace.heavenlyStem}${palace.earthlyBranch} · ${palace.changsheng12}`,`${palace.decadal.range.join("–")}岁`]){
          const line=document.createElement("span");line.textContent=text;footer.append(line);
        }
        cell.append(footer); host.append(cell);
      });
      fitChart();
    } catch (error) {
      host.textContent = error.message || "出生资料无法排盘";
    }
  }
  window.MyFateZiwei = {refresh,build,analyze};
  document.addEventListener("DOMContentLoaded", () => {
    const button = document.getElementById("ziweiToggle");
    const full = document.getElementById("fullChart");
    const host = document.createElement("div");
    host.id = "ziweiChart"; host.hidden = true;
    full.append(host);
    button.addEventListener("click", () => {
      active = !active;
      button.textContent = active ? "八字命盘" : "紫微斗数";
      button.setAttribute("aria-pressed", String(active));
      full.classList.toggle("is-ziwei", active);
      host.hidden = !active;
      full.querySelector(".panel-title h2").textContent = active ? "紫微斗数命盘" : "八字排盘结果";
      if (active) render();
    });
  });
})();
