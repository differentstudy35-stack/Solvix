let state = { user:null, csrfToken:null };

const $ = id => document.getElementById(id);

async function api(url, options={}) {
  const opts = { ...options, headers: { "Content-Type":"application/json", ...(options.headers||{}) } };
  if (state.csrfToken && ["POST","PUT","PATCH","DELETE"].includes((opts.method||"GET").toUpperCase())) {
    opts.headers["x-csrf-token"] = state.csrfToken;
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(()=>({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function toast(message) {
  $("toast").textContent = message;
  $("toast").style.display = "block";
  setTimeout(() => $("toast").style.display = "none", 2500);
}

function openModal(html) {
  $("modalContent").innerHTML = html;
  $("modal").classList.remove("hidden");
}
function closeModal(){ $("modal").classList.add("hidden"); }
$("closeModal").onclick = closeModal;

function authForms(type) {
  const isLogin = type === "login";
  openModal(`
    <h2>${isLogin ? "Welcome back" : "Create your Solvix account"}</h2>
    <p class="muted">${isLogin ? "Login to continue." : "Choose the account type that matches you."}</p>
    ${isLogin ? "" : `<label>Name</label><input id="name" placeholder="Your name or company name">`}
    <label>Email</label><input id="email" type="email" placeholder="you@example.com">
    <label>Password</label><input id="password" type="password" placeholder="Minimum 8 characters">
    ${isLogin ? "" : `<label>Account type</label>
      <select id="role"><option value="company">Company — post problems</option><option value="solver">Solver — submit solutions</option></select>`}
    <div class="form-actions"><button class="primary" id="submitAuth">${isLogin ? "Login" : "Create account"}</button></div>
  `);
  $("submitAuth").onclick = async () => {
    try {
      const body = { email:$("email").value, password:$("password").value };
      if (!isLogin) Object.assign(body,{name:$("name").value,role:$("role").value});
      const data = await api(isLogin ? "/api/auth/login" : "/api/auth/register",{method:"POST",body:JSON.stringify(body)});
      state.user=data.user; state.csrfToken=data.csrfToken;
      closeModal(); await refresh();
      toast(isLogin ? "Logged in." : "Account created.");
    } catch(e){ toast(e.message); }
  };
}

$("loginBtn").onclick=()=>authForms("login");
$("registerBtn").onclick=()=>authForms("register");

$("logoutBtn").onclick=async()=>{
  try { await api("/api/auth/logout",{method:"POST"}); }
  catch {}
  state={user:null,csrfToken:null}; await refresh(); toast("Logged out.");
};

$("postBtn").onclick=()=>{
  openModal(`
    <h2>Post a company problem</h2>
    <p class="muted">The problem is public. Solutions submitted by solvers remain private to your company.</p>
    <label>Title</label><input id="ptitle" maxlength="200" placeholder="What problem do you need solved?">
    <label>Description</label><textarea id="pdesc" placeholder="Explain the challenge, constraints and desired outcome."></textarea>
    <div class="form-actions"><button class="primary" id="publish">Publish problem</button></div>
  `);
  $("publish").onclick=async()=>{
    try{
      const data=await api("/api/problems",{method:"POST",body:JSON.stringify({title:$("ptitle").value,description:$("pdesc").value})});
      closeModal(); await refresh(); toast("Problem published.");
    }catch(e){toast(e.message)}
  };
};

async function loadProblems(){
  const data=await api("/api/problems");
  $("problemList").innerHTML = data.problems.length ? data.problems.map(p=>`
    <article class="card">
      <span class="tag">${escapeHtml(p.company_name)}</span>
      <h3>${escapeHtml(p.title)}</h3>
      <p class="muted">${escapeHtml(p.description)}</p>
      ${state.user?.role==="solver" ? `<button class="primary" onclick="submitSolution(${p.id})">Submit solution</button>` : ""}
    </article>
  `).join("") : `<div class="empty">No problems posted yet.</div>`;
}

window.submitSolution=(problemId)=>{
  openModal(`
    <h2>Submit your solution</h2>
    <p class="muted">Only the company that owns this problem can see your submission.</p>
    <textarea id="solution" placeholder="Explain your solution..."></textarea>
    <div class="form-actions"><button class="primary" id="sendSolution">Send privately</button></div>
  `);
  $("sendSolution").onclick=async()=>{
    try{
      await api(`/api/problems/${problemId}/solutions`,{method:"POST",body:JSON.stringify({body:$("solution").value})});
      closeModal(); toast("Solution sent privately.");
    }catch(e){toast(e.message)}
  };
};

async function loadDashboard(){
  if(!state.user){$("dashboard").classList.add("hidden");return;}
  $("dashboard").classList.remove("hidden");
  $("dashboardTitle").textContent = state.user.role==="company" ? "Your company problems" : "Your submitted solutions";

  if(state.user.role==="company"){
    const data=await api("/api/company/problems");
    $("dashboardContent").innerHTML=data.problems.length ? data.problems.map(p=>`
      <div class="card" style="margin-bottom:14px">
        <span class="tag">${p.solution_count} solution(s)</span>
        <h3>${escapeHtml(p.title)}</h3>
        <p class="muted">${escapeHtml(p.description)}</p>
        <button class="primary" onclick="viewSolutions(${p.id})">View private solutions</button>
      </div>`).join("") : `<div class="empty">You haven't posted a problem yet.</div>`;
  } else {
    const data=await api("/api/solver/solutions");
    $("dashboardContent").innerHTML=data.solutions.length ? data.solutions.map(s=>`
      <div class="card" style="margin-bottom:14px">
        <span class="tag">Submitted</span>
        <h3>${escapeHtml(s.problem_title)}</h3>
        <p class="muted">${escapeHtml(s.body)}</p>
      </div>`).join("") : `<div class="empty">You haven't submitted any solutions yet.</div>`;
  }
}

window.viewSolutions=async(problemId)=>{
  try{
    const data=await api(`/api/company/problems/${problemId}/solutions`,{headers:{"x-csrf-token":state.csrfToken}});
    openModal(`
      <h2>Private solutions</h2>
      <p class="muted">Only your company can access these submissions.</p>
      ${data.solutions.length ? data.solutions.map(s=>`
        <div class="solution"><strong>${escapeHtml(s.solver_name)}</strong><p>${escapeHtml(s.body)}</p></div>
      `).join("") : `<div class="empty">No solutions yet.</div>`}
    `);
  }catch(e){toast(e.message)}
};

function escapeHtml(value){
  return String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]));
}

async function refresh(){
  try{
    const me=await api("/api/auth/me");
    state.user=me.user; state.csrfToken=me.csrfToken;
  }catch{
    state={user:null,csrfToken:null};
  }

  $("loginBtn").classList.toggle("hidden",!!state.user);
  $("registerBtn").classList.toggle("hidden",!!state.user);
  $("logoutBtn").classList.toggle("hidden",!state.user);
  $("postBtn").classList.toggle("hidden",state.user?.role!=="company");

  $("heroActions").innerHTML=state.user
    ? `<span class="tag">Logged in as ${escapeHtml(state.user.name)} · ${state.user.role}</span>`
    : `<button class="primary" onclick="authForms('register')">Create an account</button>`;

  await loadProblems();
  await loadDashboard();
}

refresh();
