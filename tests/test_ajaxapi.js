"use strict";

var AjaxApi = require('../lib/ajaxapi.js');

// jqAjax stand-in that just records what it was called with
function fakeJqAjax(capturedArgs) {
    return function (args) {
        capturedArgs.push(args);
        return {
            then: function () { return this; },
            fail: function () { return this; }
        };
    };
}

// ...and one that answers with (data), as jQuery's deferred does
function fakeJqAjaxReturning(capturedArgs, data) {
    return function (args) {
        capturedArgs.push(args);
        return {
            then: function (cb) {
                cb(data, 'success', { getResponseHeader: function () { return 'application/json'; } });
                return this;
            },
            fail: function () { return this; }
        };
    };
}

// localStorage stand-in, backed by a plain object
function fakeLocalStorage() {
    var store = {};
    return {
        getItem: function (k) { return store.hasOwnProperty(k) ? store[k] : null; },
        setItem: function (k, v) { store[k] = v; },
        removeItem: function (k) { delete store[k]; }
    };
}

module.exports.test_portalRoot_defaultsToNull = function (test) {
    global.window = { localStorage: fakeLocalStorage() };
    test.equal(new AjaxApi(function () {}).portalRoot, null);
    test.done();
};

module.exports.test_rootRelativeUrl_resolvedAgainstPortalRoot = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/++tw.quizdb++/' } };
    new AjaxApi(fakeJqAjax(captured)).getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].url, 'https://tutor-web.example/@@quizdb-subscriptions');
    test.done();
};

module.exports.test_rootRelativeUrl_trailingSlashNotDoubled = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example' } };
    new AjaxApi(fakeJqAjax(captured)).getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].url, 'https://tutor-web.example/@@quizdb-subscriptions');
    test.done();
};

module.exports.test_absoluteUrl_leftUntouchedByPortalRoot = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    new AjaxApi(fakeJqAjax(captured)).getJson('https://elsewhere.example/foo');
    test.equal(captured[0].url, 'https://elsewhere.example/foo');
    test.done();
};

module.exports.test_rootRelativeUrl_leftUntouchedWithoutOverride = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), location: "http://tw.net/" };
    new AjaxApi(fakeJqAjax(captured)).getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].url, 'http://tw.net/@@quizdb-subscriptions');
    test.done();
};

module.exports.test_ploneRedirect_setsLocationWithoutCordova = function (test) {
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' }, location: {} };
    new AjaxApi(function () {}).ploneRedirect('/foo');
    test.equal(global.window.location.href, 'https://tutor-web.example/foo');
    test.done();
};

module.exports.test_ploneRedirect_opensSystemBrowserUnderCordova = function (test) {
    var opened = [];
    global.window = {
        localStorage: fakeLocalStorage(),
        twConfig: { portalRoot: 'https://tutor-web.example/' },
        location: {},
        cordova: { InAppBrowser: { open: function (url, target) { opened.push([url, target]); } } }
    };
    new AjaxApi(function () {}).ploneRedirect('/foo');
    test.deepEqual(opened, [['https://tutor-web.example/foo', '_system']]);
    test.equal(global.window.location.href, undefined);
    test.done();
};

module.exports.test_relativeUrl_resolvedAgainstFullPath = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/++tw.quizdb++/' } };
    new AjaxApi(fakeJqAjax(captured)).getJson('@@stuff');
    test.equal(captured[0].url, 'https://tutor-web.example/++tw.quizdb++/@@stuff');
    test.done();
};

module.exports.test_syncLecture_defaultsToTheLectureItself = function (test) {
    var captured = [], lecture = {
        uri: '/tutorials/dept/12.json',
        answerQueue: [],
        questions: [{ uri: 'ut:question0' }],
        settings: { hist_sel: '0' },
    };
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };

    // No sync endpoint configured, so a lecture syncs to itself - which is
    // where the Plone backend expects it, and it wants the whole lecture:
    // what it hands back is built from what it was sent
    new AjaxApi(fakeJqAjax(captured)).syncLecture(lecture);
    test.equal(captured[0].url, 'https://tutor-web.example/tutorials/dept/12.json');
    test.equal(captured[0].type, 'POST');
    test.deepEqual(JSON.parse(captured[0].data), lecture);
    test.done();
};

module.exports.test_syncLecture_sendsTheSyncEndpointOnlyWhatItNeeds = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        syncUri: '/sync',
    } };

    // One endpoint for every lecture, which is what lets the bundled content
    // keep the paths the dump gave it - so the lecture says which it is...
    new AjaxApi(fakeJqAjax(captured)).syncLecture({
        uri: '/tutorials/dept/12.json',
        answerQueue: [{ uri: 'ut:question0', answer_time: 1792403615 }],
        questions: [{ uri: 'ut:question0' }, { uri: 'ut:question1' }],
        settings: { hist_sel: '0' },
        title: 'A lecture',
        question_uri: '/tutorials/dept/12/all-questions',
    });
    test.equal(captured[0].url, 'https://tutor-web.example/sync');

    // ...and nothing else goes with it. The questions and the settings came
    // from a server in the first place.
    test.deepEqual(JSON.parse(captured[0].data), {
        uri: '/tutorials/dept/12.json',
        answerQueue: [{ uri: 'ut:question0', answer_time: 1792403615 }],
    });
    test.done();
};

module.exports.test_syncLecture_passesExtrasThrough = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };

    // A lecture sync is given longer than the five seconds everything else gets
    new AjaxApi(fakeJqAjax(captured)).syncLecture({ uri: 'ut:lecture0' }, { timeout: 60000 });
    test.equal(captured[0].timeout, 60000);
    test.done();
};

module.exports.test_syncLecture_fetchesALectureWeDontHoldFromTheBundle = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        seedSubscriptions: '/subscriptions.json',
        syncUri: '/sync',
    }, location: { href: 'https://tutorweb-quiz-app/start.html' } };

    // No questions in it, so it's a lecture we have never seen: an app build
    // has the content of one bundled at the URI the dump gave it, and a GET
    // of that needs neither network nor login
    new AjaxApi(fakeJqAjax(captured)).syncLecture({ uri: '/tutorials/dept/12.json', answerQueue: [] });
    test.equal(captured[0].url, 'https://tutorweb-quiz-app/tutorials/dept/12.json');
    test.equal(captured[0].type, 'GET');
    test.equal(captured[0].data, undefined, 'nothing to send with it');
    test.done();
};

module.exports.test_syncLecture_fetchesALectureHeldWithNoQuestionsFromTheBundle = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        seedSubscriptions: '/subscriptions.json',
        syncUri: '/sync',
    }, location: { href: 'https://tutorweb-quiz-app/start.html' } };

    // An empty question list is a lecture we don't hold the content of, not
    // one we hold and that is empty: an app that stored this lecture before
    // the dump listed its historical questions has one, and re-reading the
    // bundle is what repairs it. Nothing to send either way - a lecture with
    // no question to ask has no answers in it.
    new AjaxApi(fakeJqAjax(captured)).syncLecture({
        uri: '/tutorials/dept/12.json',
        answerQueue: [],
        questions: [],
        settings: { hist_sel: '1' },
    });
    test.equal(captured[0].url, 'https://tutorweb-quiz-app/tutorials/dept/12.json');
    test.equal(captured[0].type, 'GET');
    test.equal(captured[0].data, undefined, 'nothing to send with it');
    test.done();
};

module.exports.test_syncLecture_aLectureWeDontHoldWithNoBundleComesFromThePortal = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        syncUri: '/sync',
    }, location: { href: 'https://tutorweb-quiz-app/start.html' } };

    // Nothing seeded, so these paths are the portal's and there is no
    // bundle to look in
    new AjaxApi(fakeJqAjax(captured)).syncLecture({ uri: '/tutorials/dept/12.json', answerQueue: [] });
    test.equal(captured[0].url, 'https://tutor-web.example/tutorials/dept/12.json');
    test.done();
};

module.exports.test_getJson_parsesABodyNobodyLabelledAsJson = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        seedSubscriptions: '/subscriptions.json',
        syncUri: '/sync',
    }, location: { href: 'https://tutorweb-quiz-app/start.html' } };

    // What the WebView's asset handler does to a bundled file: hands back
    // the bytes with a Content-Type jQuery can make nothing of, so jQuery
    // does not parse it. It is still JSON, and it is still what we asked for
    api = new AjaxApi(fakeJqAjaxReturning(captured, '{"children": [{"title": "Integer arithmetic"}]}'));

    return api.syncSubscriptions({}).then(function (table) {
        test.deepEqual(table, { children: [{ title: 'Integer arithmetic' }] });
        test.done();
    });
};

module.exports.test_getJson_aBodyThatIsNotJsonIsReportedWithTheStartOfIt = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };

    // An error page where the table should be. "Got a string" says nothing
    // about which string, and the first line of it is usually the whole answer
    api = new AjaxApi(fakeJqAjaxReturning(captured, '<html><body>404 Not Found</body></html>'));

    return api.getJson('/@@quizdb-subscriptions').then(function () {
        test.ok(false, 'should not have resolved');
        test.done();
    }, function (err) {
        test.ok(/Not JSON whilst fetching/.test(err.message), err.message);
        test.ok(/404 Not Found/.test(err.message), err.message);
        test.done();
    });
};

module.exports.test_syncSubscriptions_asksPloneForTheTable = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };

    // Nothing bundled, so the server is the only source there is - and it's
    // the server that decides what this student is subscribed to
    new AjaxApi(fakeJqAjax(captured)).syncSubscriptions({ del_lec: '/tutorials/dept/12.json' });
    test.equal(captured[0].url, 'https://tutor-web.example/@@quizdb-subscriptions');
    test.equal(captured[0].type, 'POST');
    test.deepEqual(JSON.parse(captured[0].data), { del_lec: '/tutorials/dept/12.json' });
    test.done();
};

module.exports.test_syncSubscriptions_readsTheBundledTableWhereThereIsOne = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        seedSubscriptions: '/subscriptions.json',
        syncUri: '/sync',
    }, location: { href: 'https://tutorweb-quiz-app/start.html' } };

    // The table an app build ships with, which is all of what it ships and
    // nothing about what the student subscribed to - so the add / del it was
    // given go nowhere
    new AjaxApi(fakeJqAjax(captured)).syncSubscriptions({ del_lec: '/tutorials/dept/12.json' });
    // The app's own origin, not portalRoot: the point of a bundled table is
    // a first run that needs no server, and portalRoot is the server
    test.equal(captured[0].url, 'https://tutorweb-quiz-app/subscriptions.json');
    test.equal(captured[0].type, 'GET');
    test.equal(captured[0].data, undefined);
    test.done();
};

module.exports.test_contentUrl_theEndpointsStayOnThePortal = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        seedSubscriptions: '/subscriptions.json',
        syncUri: '/sync',
    }, location: { href: 'https://tutorweb-quiz-app/start.html' } };
    api = new AjaxApi(fakeJqAjax(captured));

    // A seeded build reads its content out of the bundle, but register,
    // sync and award are the three things it cannot do for itself - those
    // are the backend's, wherever portalRoot says that is
    api.registerStudent({});
    test.equal(captured[0].url, 'https://tutor-web.example/register');
    api.syncLecture({ uri: '/tutorials/dept/12.json', answerQueue: [], questions: {} });
    test.equal(captured[1].url, 'https://tutor-web.example/sync');
    api.studentAward({});
    test.equal(captured[2].url, 'https://tutor-web.example/award');

    // ...and the content itself is not on it
    test.equal(api.contentUrl('/questions/4596/10026.json'),
        'https://tutorweb-quiz-app/questions/4596/10026.json');
    test.done();
};

module.exports.test_contentUrl_withoutABundleItIsThePortalsPath = function (test) {
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
    }, location: { href: 'https://tutor-web.example/some/page' } };

    // Nothing shipped these, so asking the app for them would be asking for
    // files it never had
    test.equal(new AjaxApi(function () {}).contentUrl('/questions/4596/10026.json'),
        'https://tutor-web.example/questions/4596/10026.json');
    test.done();
};

module.exports.test_registerStudent_needsSomewhereToRegister = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };

    // Plone knows who we are from the login, and there is no /register on
    // it: nothing is sent, and nothing comes back to keep
    return new AjaxApi(fakeJqAjax(captured)).registerStudent({ uuid: 'ut:uuid' }).then(function (reg) {
        test.equal(reg, null);
        test.deepEqual(captured, []);
        test.done();
    });
};

module.exports.test_relativeUrl_isHowRegisterFindsTheServer = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/++tw.quizdb++/',
        syncUri: '/sync',
    } };

    // quizlib says who to register and leaves the rest to us, so a build is
    // pointed at a backend by portalRoot alone
    new AjaxApi(fakeJqAjax(captured)).registerStudent({ uuid: 'x' });
    test.equal(captured[0].url, 'https://tutor-web.example/++tw.quizdb++/register');
    test.equal(captured[0].type, 'POST');
    test.deepEqual(JSON.parse(captured[0].data), { uuid: 'x' });
    test.done();
};

module.exports.test_studentAward_asksPloneWhereThereIsNoBackend = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };

    new AjaxApi(fakeJqAjax(captured)).studentAward({ walletId: 'B1234', captchaResponse: 'ok' });
    test.equal(captured[0].url, 'https://tutor-web.example/@@quizdb-student-award');
    test.equal(captured[0].type, 'POST');
    test.deepEqual(JSON.parse(captured[0].data), { walletId: 'B1234', captchaResponse: 'ok' });
    test.done();
};

module.exports.test_studentAward_hasItsOwnEndpointOnTheBackend = function (test) {
    var captured = [];
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/++tw.quizdb++/',
        syncUri: '/sync',
    } };

    // Its own endpoint rather than part of a lecture sync: a claim is about
    // a student rather than any one lecture, and it moves coin
    new AjaxApi(fakeJqAjax(captured)).studentAward({ walletId: null, captchaResponse: null });
    test.equal(captured[0].url, 'https://tutor-web.example/++tw.quizdb++/award');
    test.equal(captured[0].type, 'POST');
    test.done();
};

module.exports.test_token_notAttachedWhenAbsent = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    api = new AjaxApi(fakeJqAjax(captured));
    api.getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].headers, undefined);
    test.done();
};

module.exports.test_token_attachedAsAuthorizationHeader = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    api = new AjaxApi(fakeJqAjax(captured));
    api.setToken('abc123');
    api.getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].headers.Authorization, 'Bearer abc123');
    test.done();
};

module.exports.test_studentUuid_comesFromRegistering = function (test) {
    var captured = [], api, uuid = '6f9619ff-8b86-4011-b42d-00c04fc964ff';
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        syncUri: '/sync',
    } };
    api = new AjaxApi(fakeJqAjaxReturning(captured, { uuid: uuid, settings: {} }));

    // Nobody until the server says who we are: nothing on the client mints
    // an identity, so talking to it carries none either
    test.equal(api.studentUuid(), null);
    api.getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].headers, undefined);

    return api.registerStudent({ client_time: 1792403610 }).then(function (reg) {
        // Registering says when, and nothing about who - that comes back
        test.deepEqual(JSON.parse(captured[1].data), { client_time: 1792403610 });
        test.equal(reg.uuid, uuid);

        // ...and is who we are from here on, stored raw so anything else
        // reading the key gets a uuid and not JSON
        test.equal(api.studentUuid(), uuid);
        test.equal(window.localStorage.getItem('_student_uuid'), uuid);
        test.done();
    });
};

module.exports.test_studentUuid_notKeptWithoutOne = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    api = new AjaxApi(fakeJqAjaxReturning(captured, {}));

    // Nowhere to register, so nobody to be: a Plone deployment knows who we
    // are from the login, and an answer there is chained to nothing
    return api.registerStudent({ client_time: 1792403610 }).then(function (reg) {
        test.equal(reg, null);
        test.deepEqual(captured, [], 'nothing sent');
        test.equal(api.studentUuid(), null);
        test.done();
    });
};

module.exports.test_studentUuid_attachedAsHeader = function (test) {
    var captured = [], api, uuid;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    uuid = '6f9619ff-8b86-4011-b42d-00c04fc964ff';
    // As registering left it - see test_studentUuid_comesFromRegistering
    window.localStorage.setItem('_student_uuid', uuid);
    api = new AjaxApi(fakeJqAjax(captured));

    api.getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].headers['X-Student-Uuid'], uuid);

    // ...and alongside the token rather than instead of it
    api.setToken('abc123');
    api.postJson('/@@quizdb-sync', {});
    test.equal(captured[1].headers.Authorization, 'Bearer abc123');
    test.equal(captured[1].headers['X-Student-Uuid'], uuid);
    test.done();
};

module.exports.test_studentUuid_survivesLogout = function (test) {
    var captured = [], api, uuid;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    uuid = '6f9619ff-8b86-4011-b42d-00c04fc964ff';
    window.localStorage.setItem('_student_uuid', uuid);
    api = new AjaxApi(fakeJqAjax(captured));

    // Forgetting a credential isn't forgetting who was answering: the answer
    // chain the uuid roots outlives any one login
    api.setToken('abc123');
    api.clearToken();
    api.getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].headers.Authorization, undefined);
    test.equal(captured[0].headers['X-Student-Uuid'], uuid);
    test.done();
};

module.exports.test_token_clearedTokenNotReused = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    api = new AjaxApi(fakeJqAjax(captured));
    api.setToken('abc123');
    api.clearToken();
    api.getJson('/@@quizdb-subscriptions');
    test.equal(captured[0].headers, undefined);
    test.done();
};

module.exports.test_login_postsCredentialsAndStoresToken = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    api = new AjaxApi(function (args) {
        captured.push(args);
        return {
            then: function (onSuccess) {
                onSuccess({token: 'xyz789'}, 'success', {getResponseHeader: function () { return null; }});
                return this;
            },
            fail: function () { return this; }
        };
    });

    api.login('alice', 'hunter2').then(function () {
        test.equal(captured[0].url, 'https://tutor-web.example/@@jwt-login');
        test.equal(JSON.parse(captured[0].data).login, 'alice');
        test.equal(JSON.parse(captured[0].data).password, 'hunter2');
        test.equal(api.getToken(), 'xyz789');
        test.done();
    })['catch'](function (err) {
        test.ok(false, err.message);
        test.done();
    });
};

module.exports.test_logout_noTokenSkipsRequest = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    api = new AjaxApi(fakeJqAjax(captured));

    api.logout().then(function () {
        test.equal(captured.length, 0);
        test.done();
    })['catch'](function (err) {
        test.ok(false, err.message);
        test.done();
    });
};

module.exports.test_logout_revokesTokenServerSideThenClearsItLocally = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    api = new AjaxApi(function (args) {
        captured.push(args);
        return {
            then: function (onSuccess) {
                onSuccess({ok: true}, 'success', {getResponseHeader: function () { return null; }});
                return this;
            },
            fail: function () { return this; }
        };
    });
    api.setToken('xyz789');

    api.logout().then(function () {
        test.equal(captured[0].url, 'https://tutor-web.example/@@jwt-logout');
        test.equal(captured[0].headers.Authorization, 'Bearer xyz789');
        test.equal(api.getToken(), null);
        test.done();
    })['catch'](function (err) {
        test.ok(false, err.message);
        test.done();
    });
};

module.exports.test_logout_clearsTokenLocallyEvenIfServerCallFails = function (test) {
    var api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: { portalRoot: 'https://tutor-web.example/' } };
    api = new AjaxApi(function () {
        return {
            then: function () { return this; },
            fail: function (onFail) {
                onFail({status: 0}, 'error', undefined);
                return this;
            }
        };
    });
    api.setToken('xyz789');

    api.logout().then(function () {
        test.equal(api.getToken(), null);
        test.done();
    })['catch'](function (err) {
        test.ok(false, err.message);
        test.done();
    });
};

// window.caches/window.fetch stand-in for a cache-miss, capturing the fetch() call it makes
function fakeCachesAndFetch(capturedFetchOpts) {
    return {
        caches: {
            open: function () {
                return Promise.resolve({
                    match: function () { return Promise.resolve(undefined); },
                    put: function () { return Promise.resolve(); }
                });
            },
            delete: function () { return Promise.resolve(); }
        },
        fetch: function (url, opts) {
            capturedFetchOpts.push(opts);
            return Promise.resolve({
                ok: true,
                clone: function () { return this; },
                headers: {get: function () { return 'application/json'; }},
                json: function () { return Promise.resolve({ok: true}); },
                text: function () { return Promise.resolve('{}'); }
            });
        },
        Response: function (body, init) { return {body: body, init: init}; }
    };
}

module.exports.test_getCachedJson_notAttachedWhenAbsent = function (test) {
    var captured = [], api, extra;
    extra = fakeCachesAndFetch(captured);
    global.window = {
        localStorage: fakeLocalStorage(),
        twConfig: { portalRoot: 'https://tutor-web.example/' },
        caches: extra.caches,
        fetch: extra.fetch,
        Response: extra.Response
    };
    api = new AjaxApi(function () {});

    api.getCachedJson('/@@quizdb-subscriptions', {}).then(function () {
        test.equal(captured[0].headers, undefined);
        test.done();
    })['catch'](function (err) {
        test.ok(false, err.message);
        test.done();
    });
};

module.exports.test_getCachedJson_attachesAuthorizationHeader = function (test) {
    var captured = [], api, extra;
    extra = fakeCachesAndFetch(captured);
    global.window = {
        localStorage: fakeLocalStorage(),
        twConfig: { portalRoot: 'https://tutor-web.example/' },
        caches: extra.caches,
        fetch: extra.fetch,
        Response: extra.Response
    };
    api = new AjaxApi(function () {});
    api.setToken('abc123');

    api.getCachedJson('/@@quizdb-subscriptions', {}).then(function () {
        test.equal(captured[0].headers.Authorization, 'Bearer abc123');
        test.done();
    })['catch'](function (err) {
        test.ok(false, err.message);
        test.done();
    });
};


// window.caches stand-in with a real backing store, so a write can be read back
function fakeStatefulCaches(store) {
    return {
        caches: {
            open: function () {
                return Promise.resolve({
                    match: function (url) { return Promise.resolve(store[url]); },
                    put: function (url, response) { store[url] = response; return Promise.resolve(); }
                });
            },
            delete: function () { return Promise.resolve(); }
        },
        Response: function (body, init) {
            this.body = body;
            this.init = init;
            this.text = function () { return Promise.resolve(body); };
        }
    };
}

module.exports.test_injectCache_readBackByGetCachedJson = function (test) {
    var store = {}, fetched = [], api, extra;
    extra = fakeStatefulCaches(store);
    global.window = {
        localStorage: fakeLocalStorage(),
        twConfig: { portalRoot: 'https://tutor-web.example/' },
        caches: extra.caches,
        Response: extra.Response,
        fetch: function (url) { fetched.push(url); return Promise.reject(new Error('should not fetch')); }
    };
    api = new AjaxApi(function () {});

    api.injectCache('/dept1/lec1/quizdb-all-questions?abc123', {'ut:qn1': {title: 'Question 1'}}).then(function () {
        // Stored under the resolved URL, so getCachedJson's lookup finds it
        test.deepEqual(Object.keys(store), ['https://tutor-web.example/dept1/lec1/quizdb-all-questions?abc123']);
        return api.getCachedJson('/dept1/lec1/quizdb-all-questions?abc123', {});
    }).then(function (data) {
        test.deepEqual(data, {'ut:qn1': {title: 'Question 1'}});
        test.deepEqual(fetched, [], "Should be served from cache, not the network");
        test.done();
    })['catch'](function (err) {
        test.ok(false, err.message);
        test.done();
    });
};

module.exports.test_injectCache_rejectsWithoutCacheStorage = function (test) {
    global.window = {
        localStorage: fakeLocalStorage(),
        twConfig: { portalRoot: 'https://tutor-web.example/' }
    };

    new AjaxApi(function () {}).injectCache('/lec1/quizdb-all-questions?abc123', {}).then(function () {
        test.ok(false, "Should not have resolved");
        test.done();
    })['catch'](function (err) {
        test.ok(err.message.indexOf('tutorweb::error::') === 0, err.message);
        test.done();
    });
};

module.exports.test_syncLecture_takesTheNoticeOffTheReply = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        syncUri: '/sync',
    } };

    api = new AjaxApi(fakeJqAjaxReturning(captured, {
        settings: { hist_sel: '0' },
        answerQueue: [],
        notice: { level: 'error', text: 'We had a break-in.' }
    }));
    test.equal(api.lastNotice(), null, 'nothing until a sync has brought one');

    return api.syncLecture({ uri: 'ut:lecture0', questions: {}, answerQueue: [] }).then(function (lecture) {
        // Kept here for usermenu.js to draw...
        test.deepEqual(api.lastNotice(), {
            level: 'error', text: 'We had a break-in.'
        });

        // ...and taken off the lecture, because quizlib copies every key of
        // this onto the lecture and saves it - left on, the notice would be
        // written into local storage per lecture and stale there for ever
        test.equal(lecture.notice, undefined);
        test.deepEqual(lecture, { settings: { hist_sel: '0' }, answerQueue: [] });
        test.done();
    });
};

module.exports.test_syncLecture_leavesTheLastNoticeAloneWhenThereIsNone = function (test) {
    var captured = [], api;
    global.window = { localStorage: fakeLocalStorage(), twConfig: {
        portalRoot: 'https://tutor-web.example/',
        syncUri: '/sync',
    } };

    api = new AjaxApi(fakeJqAjaxReturning(captured, {
        settings: {},
        answerQueue: [],
    }));

    // A reply with nothing to say leaves the last notice where it is,
    // rather than clearing one an earlier sync brought back
    return api.syncLecture({ uri: 'ut:lecture0', questions: {}, answerQueue: [] }).then(function () {
        test.equal(api.lastNotice(), null);
        test.done();
    });
};
