(function () {
  "use strict";
  let context = null;
  let active = false;
  const positions = [[1,4],[1,3],[1,2],[1,1],[2,1],[3,1],[4,1],[4,2],[4,3],[4,4],[3,4],[2,4]];
  const themes = {命宫:"性格与做事方式",兄弟:"兄弟姐妹和平辈互助",夫妻:"婚恋、伴侣相处",子女:"子女互动与培养",财帛:"收入、开销和积累",疾厄:"身心状态与生活节律",迁移:"出行与外地发展",仆役:"朋友、合作和团队",交友:"朋友、合作和团队",官禄:"事业方向与职位发展",田宅:"居住、房产与家庭资产",福德:"精神满足与休闲",父母:"父母长辈和家庭支持"};
  const traits = {紫微:"重统筹和主导",天机:"善规划应变，想法易反复",太阳:"愿意承担和付出",武曲:"重执行与实际回报",天同:"重舒适和气",廉贞:"重原则与人际边界",天府:"重稳定和资源管理",太阴:"细腻谨慎，重安全感",贪狼:"善社交，兴趣广",巨门:"善表达辨析，也易有言语分歧",天相:"重协调、公平和规则",天梁:"重照顾、责任与经验",七杀:"果断独立，重突破",破军:"倾向改变旧安排"};
  function showPalace(chart,index) {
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
  function render() {
    const host = document.getElementById("ziweiChart");
    host.replaceChildren();
    try {
      if (!window.iztro?.astro || !context) throw new Error("排盘组件未加载，请刷新重试");
      const date = context.birthDate;
      const hour = date.getHours();
      const timeIndex = hour === 23 ? 12 : Math.floor((hour + 1) / 2);
      const chart = window.iztro.astro.bySolar(
        `${date.getFullYear()}-${date.getMonth()+1}-${date.getDate()}`,
        timeIndex, context.state.gender, true, "zh-CN"
      );
      const center = document.createElement("div");
      center.className = "ziwei-center";
      for (const text of ["紫微斗数", context.state.name || "命主",
        `${chart.gender} · ${chart.fiveElementsClass}`, chart.solarDate,
        chart.lunarDate, `${chart.time} ${chart.timeRange}`,
        `命主 ${chart.soul} · 身主 ${chart.body}`]) {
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
        cell.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();showPalace(chart,index);}});
        cell.style.gridColumn = positions[index][0];
        cell.style.gridRow = positions[index][1];
        const title = document.createElement("h3");
        title.textContent = palace.name + (palace.isBodyPalace ? " · 身" : "");
        cell.append(title);
        const stars = document.createElement("div"); stars.className = "ziwei-stars";
        [...palace.majorStars,...palace.minorStars,...palace.adjectiveStars].forEach(star => {
          const item = document.createElement("span");
          item.className = palace.majorStars.includes(star) ? "ziwei-major" : "";
          item.textContent = star.name + (star.brightness ? ` ${star.brightness}` : "") + (star.mutagen ? ` 化${star.mutagen}` : "");
          stars.append(item);
        });
        if (!palace.majorStars.length) {
          const empty = document.createElement("span"); empty.textContent = "无主星"; stars.prepend(empty);
        }
        cell.append(stars);
        const footer = document.createElement("div"); footer.className = "ziwei-palace-footer";
        footer.textContent = `${palace.heavenlyStem}${palace.earthlyBranch} · ${palace.changsheng12} · ${palace.decadal.range.join("–")}岁`;
        cell.append(footer); host.append(cell);
      });
    } catch (error) {
      host.textContent = error.message || "出生资料无法排盘";
    }
  }
  window.MyFateZiwei = {refresh};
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
      if (active) render();
      full.querySelector(".panel-title h2").textContent = active ? "紫微斗数命盘" : "八字排盘结果";
    });
  });
})();
