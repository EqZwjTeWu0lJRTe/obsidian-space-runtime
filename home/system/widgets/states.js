import { renderStates } from '../components/states.js';

export default {
  id: 'states',
  meta: {
    system: true,
    settings: {
      order: 46,
      label: '状态管理',
      icon: 'layers',
      description: '新建、编辑与应用状态',
      component: 'system/components/states.js',
      export: 'renderStates',
    },
  },
  name: '状态',
  icon: 'layers',
  chrome: false,
  mount(el, api) {
    renderStates(el, api);
  },
};
