using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using PlayerDB;

string path = Path.Combine(Path.GetTempPath(), $"playerdb-{Guid.NewGuid()}.json");
string contributor = Guid.NewGuid().ToString();
var server = new FakeServer();
var http = new HttpClient(server);
Task<TimeSpan> Upload(LobbyOutbox target) => target.SendBatch(http, "http://test/", contributor);

var outbox = new LobbyOutbox(path);
outbox.Meet("a000000000000001", "Mon_key");
outbox.Meet("A000000000000001", "MONKEY");
outbox.Meet("A000000000000002", "SECOND");
outbox.Meet(null, "NOBODY");
outbox.Meet("A000000000000003", "<>");
Check(outbox.Unsent == 2, "normalizes, removes duplicates and skips empty values");

server.Reply = () => throw new HttpRequestException("offline");
Check((await Upload(outbox)).TotalSeconds == 30, "offline retries after 30 seconds");
Check((await Upload(outbox)).TotalSeconds == 60, "delay doubles on repeated failure");
Check(outbox.Unsent == 2 && outbox.ServerState.StartsWith("Offline"), "offline keeps every record");
outbox.Save();

outbox = new LobbyOutbox(path);
Check(outbox.Unsent == 2, "records survive a restart");

server.Reply = () =>
{
    var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
    response.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromHours(1));
    return response;
};
Check((await Upload(outbox)).TotalHours == 1 && outbox.Unsent == 2, "honors Retry-After and keeps records");

server.Reply = () =>
{
    outbox.Meet("A000000000000002", "RENAMED");
    return new HttpResponseMessage(HttpStatusCode.OK);
};
await Upload(outbox);
Check(outbox.Unsent == 1 && outbox.Sent == 1, "a rename during upload stays queued");
JToken sent = JObject.Parse(server.LastBody);
Check((string)sent["contributor_id"] == contributor && (string)sent["players"][0]["user_id"] == "A000000000000001"
    && (string)sent["players"][0]["username"] == "MONKEY", "body matches the API");

server.Reply = () => new HttpResponseMessage(HttpStatusCode.OK);
await Upload(outbox);
outbox.Meet("A000000000000002", "RENAMED");
Check(outbox.Unsent == 0, "a sent record is not queued again in the same session");

for (int i = 0; i < 6000; i++) outbox.Meet($"B{i:D15}", "BULK");
Check(outbox.Unsent == LobbyOutbox.MaxUnsent, "outbox size is capped");
await Upload(outbox);
Check(((JArray)JObject.Parse(server.LastBody)["players"]).Count == LobbyOutbox.BatchSize, "uploads in batches");

outbox.Save();
outbox.Forget();
Check(outbox.Unsent == 0 && !File.Exists(path), "clear removes the local file");

File.WriteAllText(path, "{broken");
Check(new LobbyOutbox(path).Unsent == 0, "a damaged file is ignored");
File.Delete(path);

if (args.Length > 0)
{
    outbox.Meet("E000000000000001", "TESTONE");
    outbox.Meet("E000000000000002", "TESTTWO");
    await outbox.SendBatch(new HttpClient(), args[0], contributor);
    Check(outbox.Unsent == 0, "uploads to " + args[0]);
}
Console.WriteLine("All passed.");

static void Check(bool condition, string name)
{
    Console.WriteLine($"{(condition ? "ok  " : "FAIL")} {name}");
    if (!condition) Environment.Exit(1);
}

sealed class FakeServer : HttpMessageHandler
{
    public Func<HttpResponseMessage> Reply;
    public string LastBody;

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        LastBody = await request.Content.ReadAsStringAsync(token);
        return Reply();
    }
}
