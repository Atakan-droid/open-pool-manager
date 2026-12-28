import { element, labels, workflowView, watchRun } from '/workflow-view.js';

export function recipesPage({ request, token, toast }) {
  const $ = id => document.getElementById(id);
  const view = $('workflow-view');
  let controller, retry, visible = false;
  function detach() {
    controller?.abort();
    clearTimeout(retry);
    $('recipe-confirm').close('later');
  }
  async function load(selected = localStorage.getItem('panel-run'), scroll = false) {
    detach();
    if (!visible) return;
    controller = new AbortController();
    const { signal } = controller;
    try {
      const [recipes, history] = await Promise.all([request('/api/recipes'), request('/api/runs')]);
      if (signal.aborted) return;
      $('recipe-list').replaceChildren(...recipes.map(recipe => {
        const card = element('article');
        const button = element('button', 'Çalıştır');
        button.disabled = history.some(r => !r.endedAt && r.cwd === recipe.cwd);
        button.onclick = async () => {
          button.disabled = true;
          try {
            const { runId } = await request('/api/runs', { recipeId: recipe.id });
            await load(runId, true);
          } catch (error) { toast(error.message, true); button.disabled = false; }
        };
        card.append(element('strong', recipe.title), element('small', recipe.steps.join(' → ')), button);
        return card;
      }));
      $('run-history').replaceChildren(...history.map(run => {
        const button = element('button', run.title);
        button.dataset.runId = run.id;
        button.append(element('small', `${new Date(run.startedAt).toLocaleString('tr-TR')} · ${labels[run.status]}`));
        button.onclick = () => load(run.id, true);
        return button;
      }));
      if (!history.length) {
        $('run-history').textContent = 'Henüz çalışma yok.';
        return view.replaceChildren();
      }
      const id = (history.find(r => r.id === selected) || history[0]).id;
      localStorage.setItem('panel-run', id);
      const run = await request(`/api/runs/${id}`);
      if (signal.aborted) return;
      const receive = workflowView(view, run, async (action, stepId) => {
        if (signal.aborted) return;
        try { await request(`/api/runs/${id}/${action}`, { stepId }); }
        catch (error) { toast(error.message, true); load(id); }
      });
      if (scroll) view.scrollIntoView({ block: 'nearest' });
      if (!run.endedAt) {
        await watchRun(id, token, signal, (type, data) => {
          receive(type, data);
          const state = type === 'approval' ? 'awaiting_approval' : type === 'step:start' ? 'running' : null;
          if (state) {
            const label = $('run-history').querySelector(`[data-run-id="${id}"] small`);
            label.textContent = `${new Date(run.startedAt).toLocaleString('tr-TR')} · ${labels[state]}`;
          }
        });
        if (!signal.aborted) load(id);
      }
    } catch (error) {
      if (!signal.aborted) {
        toast(error.message, true);
        retry = setTimeout(() => load(selected), 3000);
      }
    }
  }
  $('recipe-refresh').onclick = () => load();
  return { visible(value) { visible = value; load(); } };
}
