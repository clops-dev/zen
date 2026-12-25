/** Shown on the public page and in the portal. The package name is confirmed
 * when the CLI is published. */
export const STEPS = [
  { title: 'Install', text: 'Install Zencode with npm.', code: 'npm install -g @zencodee-cli/zencode@beta' },
  { title: 'Log in', text: 'Open a terminal and log in. Your browser asks you to approve this device.', code: 'zencode login' },
  { title: 'Open your project', text: 'Go to the folder you want to work in and start Zencode.', code: 'cd path/to/your/project\nzencode' },
];
