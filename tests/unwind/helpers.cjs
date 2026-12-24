const path = require('path');

const pluginDirectory = path.resolve(__dirname, '../../plugins/Unwind');

module.exports = {
  pluginPath: path.join(pluginDirectory, 'Unwind.js'),
  cssPath: path.join(pluginDirectory, 'Unwind.css'),
};
