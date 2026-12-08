"use strict";

/* ============================= DASHBOARD ============================= */

function renderDashboard(){
  const container = document.getElementById("workspace-content");
  if(!container) return;
  const totals = db.pallets.reduce((acc,p)=>{
    const s = palletStats(p.palletId);
    acc.pallets++; acc[s.status] = (acc[s.status]||0)+1; acc.netKg += s.netKg;
    return acc;
  }, {pallets:0, netKg:0});

  container.innerHTML = '' +
  '<div class="dash-grid">' +
    '<div class="kpis">' +
      kpiCard("Total pallets", totals.pallets, false) +
      kpiCard("Awaiting extraction", totals.awaiting||0, false) +
      kpiCard("Partially extracted", totals.partial||0, false) +
      kpiCard("Fully extracted", totals.complete||0, false) +
      kpiCard("Net honey this view", fmt(totals.netKg,1)+" kg", true) +
    '</div>' +
    '<div class="dash-section-title" style="display:flex;align-items:center;justify-content:space-between;">' +
      '<span>Pallet status</span>' +
      '<button class="tb-btn primary" onclick="openPalletForm()">'+ICONS.plus+'New pallet</button>' +
    '</div>' +
    renderGridTable({columns:[
        {key:"palletId",label:"Pallet",type:"readonly",width:110,frozen:true},
        {key:"status",label:"Status",type:"readonly",width:150,frozen:true},
        {key:"totalBoxes",label:"Boxes harvested",type:"readonly",width:120,frozen:true},
        {key:"extracted",label:"Boxes extracted",type:"readonly",width:120,frozen:true},
        {key:"netKg",label:"Net Kg PerBox",type:"readonly",width:120,frozen:true},
      ]}, []).replace('<tbody></tbody>', '<tbody>'+db.pallets.map(p=>{
        const s = palletStats(p.palletId);
        return '<tr onclick="jumpToPallet(\''+p.palletId+'\')" style="cursor:pointer">' +
          '<td class="readonly"><span class="cell-pad" style="font-family:var(--mono)">'+p.palletId+'</span></td>' +
          '<td class="readonly"><span class="cell-pad"><span class="badge '+s.status+'"><span class="badge-dot"></span>'+statusLabel(s.status)+'</span></span></td>' +
          '<td class="readonly"><span class="cell-pad">'+s.totalBoxes+'</span></td>' +
          '<td class="readonly"><span class="cell-pad">'+s.extracted+'</span></td>' +
          '<td class="readonly"><span class="cell-pad">'+fmt(s.netKg,1)+'</span></td>' +
          '<td></td>' +
        '</tr>';
      }).join("")+'</tbody>') +
  '</div>';
}

function kpiCard(label, value, accent){
  return '<div class="kpi-card '+(accent?"accent":"")+'"><span class="k">'+label+'</span><span class="v">'+value+'</span></div>';
}

function jumpToPallet(palletId){
  state.selectedPalletId = palletId;
  state.activeTab = "harvest";
  expandedRowIds = new Set();
  renderApp();
}
