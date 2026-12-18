(function () {
  "use strict";
  let context = null;
  let active = false;
  const positions = [[1,4],[1,3],[1,2],[1,1],[2,1],[3,1],[4,1],[4,2],[4,3],[4,4],[3,4],[2,4]];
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
