/**
 * Module dependencies
 */

var spawnSync = require('child_process').spawnSync;


/**
 * Check whether a Redis server is listening on the port used in .travis.yml.
 *
 * This is synchronous (thus the child process) so that it can be used to choose
 * between `describe` and `describe.skip`.
 *
 * @return {Boolean}
 */
module.exports = function isRedisAvailable() {
  var script = 'require("net").connect(6380, "127.0.0.1")'+
  '.on("connect", function() { process.exit(0); })'+
  '.on("error", function() { process.exit(1); });';
  return spawnSync(process.execPath, ['-e', script], {timeout: 5000}).status === 0;
};
