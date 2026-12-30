/** Shown on the public page and in the portal. */
export interface Step { title: string; text: string; code?: string }

export const EXTENSION: Step[] = [
  { title: 'Install', text: 'In VS Code, open Extensions and search for NezCode. The publisher is nezcode. Or run this command.', code: 'code --install-extension nezcode.nezcode' },
  { title: 'Sign in', text: 'Open NezCode from the bar on the side and select Sign in. Your browser asks you to approve this device.' },
  { title: 'Ask', text: 'Open a folder and describe a change. Review the edits, then keep them or undo them.' },
];

export const CLI: Step[] = [
  { title: 'Install', text: 'Install NezCode with npm. You need Node.js.', code: 'npm install -g @nezcode/cli' },
  { title: 'Sign in', text: 'Open a terminal and sign in. Your browser asks you to approve this device.', code: 'nezcode login' },
  { title: 'Open your project', text: 'Go to the folder you want to work in and start NezCode.', code: 'cd path/to/your/project\nnezcode' },
];
