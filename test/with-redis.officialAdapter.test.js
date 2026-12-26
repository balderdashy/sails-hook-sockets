/**
 * Module dependencies
 */

var util = require('util');
var assert = require('assert');
var _ = require('@sailshq/lodash');
var async = require('async');
var Sails = require('sails').Sails;
var OfficialRedisAdapter = require('@socket.io/redis-adapter');
var RedisClient = require('@redis/client');
var lifecycle = require('./helpers/lifecycle.helper');
var isRedisAvailable = require('./helpers/is-redis-available.helper');

(isRedisAvailable() ? describe : describe.skip)('with redis -- official adapter (`@socket.io/redis-adapter`)', function (){

  describe('using Redis clients created by the hook', function (){

    testAcrossServers(function(done) {
      return done(null, {
        // Configure port and password to match .travis.yml
        port: 6380,
        pass: 'secret'
      });
    });

  });

  describe('using custom clients from v4 of the `redis` package', function (){

    var clients = [];

    after(function (done){
      Promise.all(_.map(clients, function(client) { return client.quit(); })).then(function() { done(); }, done);
    });

    testAcrossServers(function(done) {
      var socketsConfig = {};
      Promise.all(_.map(['pubClient', 'subClient', 'adminPubClient', 'adminSubClient'], function(clientName) {
        var client = RedisClient.createClient({url: 'redis://:secret@127.0.0.1:6380'});
        client.on('error', function() {});
        clients.push(client);
        socketsConfig[clientName] = client;
        return client.connect();
      })).then(function() { done(null, socketsConfig); }, done);
    });

  });


  /**
   * Lift two servers with the socket config from `getSocketsConfig`, connect one
   * socket to each, and check that the servers can reach each other's sockets.
   */
  function testAcrossServers(getSocketsConfig) {

    var apps = [];
    var sockets = [];
    var socketIds = [];

    before(lifecycle.setup);

    before(function (done){
      async.each([1500, 1501], function (port, next){
        // (Each server needs its own Redis clients, so this is called once per server.)
        getSocketsConfig(function (err, socketsConfig){
          if (err) { return next(err); }
          var app = Sails();
          apps.push(app);
          app.lift({
            port: port,
            log: { level: 'warn' },
            globals: false,
            hooks: {
              // Inject the sockets hook in this repo into this Sails app
              sockets: require('../')
            },
            loadHooks: ['moduleloader', 'userconfig', 'http', 'sockets'],
            sockets: _.extend({
              adapter: '@socket.io/redis-adapter',
              adapterModule: OfficialRedisAdapter
            }, socketsConfig),
            routes: {
              'GET /id': function(req, res) { return res.send(req.socket.id); }
            }
          }, next);
        });
      }, done);
    });

    before(function (done){
      async.eachSeries(apps, function (app, next){
        var socket = io.sails.connect('http://localhost:'+app.config.port, {multiplex: false});
        sockets.push(socket);
        socket._received = [];
        socket.on('message', function(data) { socket._received.push(data); });
        socket.on('connect', function (){
          socket.get('/id', function (data){
            socketIds.push(data);
            return next();
          });
        });
      }, done);
    });
    after(function (done){
      async.each(sockets, function (socket, next){
        socket.on('disconnect', function (){ next(); });
        socket.disconnect();
      }, done);
    });
    after(function (done){
      async.each(apps, function (app, next){
        app.lower(next);
      }, done);
    });
    after(lifecycle.teardown);

    // Have the first server send a message, then check which of the two sockets received it.
    function assertReceivedBy(send, expected, done) {
      _.each(sockets, function(socket) { socket._received = []; });
      send(apps[0].sockets);
      setTimeout(function() {
        var received = _.pluck(sockets, '_received');
        if (!_.isEqual(received, expected)) {
          return done(new Error(util.format('Expected sockets to receive %j, but they received %j', expected, received)));
        }
        return done();
      }, 200);
    }

    it('should blast to sockets on all servers', function (done){
      assertReceivedBy(function(sailsSockets) { sailsSockets.blast('message', 'hi'); }, [['hi'], ['hi']], done);
    });

    it('should add a socket connected to another server to a room with `addRoomMembersToRooms`', function (done){
      apps[0].sockets.addRoomMembersToRooms(socketIds[1], ['funRoom', 'boringRoom'], function (err){
        if (err) { return done(err); }
        setTimeout(function() {
          assertReceivedBy(function(sailsSockets) { sailsSockets.broadcast('funRoom', 'message', 'fun'); }, [[], ['fun']], done);
        }, 200);
      });
    });

    it('should remove it again with `removeRoomMembersFromRooms`', function (done){
      apps[0].sockets.removeRoomMembersFromRooms(socketIds[1], 'funRoom', function (err){
        if (err) { return done(err); }
        setTimeout(function() {
          assertReceivedBy(function(sailsSockets) { sailsSockets.broadcast('funRoom', 'message', 'fun'); }, [[], []], done);
        }, 200);
      });
    });

    it('should make it leave its remaining rooms with `leaveAll`', function (done){
      assert(apps[1].io.sockets.adapter.rooms.has('boringRoom'));
      apps[0].sockets.leaveAll(socketIds[1], function (err){
        if (err) { return done(err); }
        setTimeout(function() {
          assertReceivedBy(function(sailsSockets) { sailsSockets.broadcast('boringRoom', 'message', 'boring'); }, [[], []], done);
        }, 200);
      });
    });

    it('should support acknowledgements from sockets on all servers', function (done){
      _.each(sockets, function(socket, i) {
        socket.on('question', function(data, reply) { reply('answer ' + i); });
      });
      apps[0].io.timeout(2000).emit('question', {}, function (err, answers){
        if (err) { return done(err); }
        assert.deepEqual(answers.sort(), ['answer 0', 'answer 1']);
        return done();
      });
    });

  }

});


describe('with a custom `adapterModule` function for `@socket.io/redis-adapter`', function (){

  after(lifecycle.teardown);

  it('should be called with the adapter options, without the hook connecting to Redis', function (done){
    var receivedOptions;
    lifecycle.setup({
      sockets: {
        adapter: '@socket.io/redis-adapter',
        adapterModule: function (adapterOptions) {
          receivedOptions = adapterOptions;
          // (this is the in-memory adapter that the Redis adapter extends)
          return Object.getPrototypeOf(OfficialRedisAdapter.RedisAdapter);
        },
        // (nothing is listening here)
        port: 1
      }
    }, function (err){
      if (err) { return done(err); }
      assert.equal(receivedOptions.port, 1);
      assert(!receivedOptions.pubClient);
      return done();
    });
  });

});
