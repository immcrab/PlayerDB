// Run with `dotnet run --project mod/tests`. Pass a server URL to also upload two test records to it.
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
Task<TimeSpan> Upload(ContributionQueue target) => target.UploadAsync(http, "http://test/", contributor);

var queue = new ContributionQueue(path);
queue.Add("a000000000000001", "Mon_key");
queue.Add("A000000000000001", "MONKEY");
queue.Add("A000000000000002", "SECOND");
queue.Add(null, "NOBODY");
queue.Add("A000000000000003", "<>");
Check(queue.PendingCount == 2, "normalizes, removes duplicates and skips empty values");

server.Reply = () => throw new HttpRequestException("offline");
Check((await Upload(queue)).TotalSeconds == 30, "offline retries after 30 seconds");
Check((await Upload(queue)).TotalSeconds == 60, "delay doubles on repeated failure");
Check(queue.PendingCount == 2 && queue.Status.StartsWith("Offline"), "offline keeps every record");
queue.Save();

queue = new ContributionQueue(path);
Check(queue.PendingCount == 2, "records survive a restart");

server.Reply = () =>
{
    var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
    response.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromHours(1));
    return response;
};
Check((await Upload(queue)).TotalHours == 1 && queue.PendingCount == 2, "honors Retry-After and keeps records");

server.Reply = () =>
{
    queue.Add("A000000000000002", "RENAMED");
    return new HttpResponseMessage(HttpStatusCode.OK);
};
await Upload(queue);
Check(queue.PendingCount == 1 && queue.SentCount == 1, "a rename during upload stays queued");
JToken sent = JObject.Parse(server.LastBody);
Check((string)sent["contributor_id"] == contributor && (string)sent["players"][0]["user_id"] == "A000000000000001"
    && (string)sent["players"][0]["username"] == "MONKEY", "body matches the API");

server.Reply = () => new HttpResponseMessage(HttpStatusCode.OK);
await Upload(queue);
queue.Add("A000000000000002", "RENAMED");
Check(queue.PendingCount == 0, "a sent record is not queued again in the same session");

for (int i = 0; i < 6000; i++) queue.Add($"B{i:D15}", "BULK");
Check(queue.PendingCount == ContributionQueue.MaxPending, "queue size is capped");
await Upload(queue);
Check(((JArray)JObject.Parse(server.LastBody)["players"]).Count == ContributionQueue.BatchSize, "uploads in batches");

queue.Save();
queue.Clear();
Check(queue.PendingCount == 0 && !File.Exists(path), "clear removes the local file");

File.WriteAllText(path, "{broken");
Check(new ContributionQueue(path).PendingCount == 0, "a damaged file is ignored");
File.Delete(path);

if (args.Length > 0)
{
    queue.Add("E000000000000001", "TESTONE");
    queue.Add("E000000000000002", "TESTTWO");
    await queue.UploadAsync(new HttpClient(), args[0], contributor);
    Check(queue.PendingCount == 0, "uploads to " + args[0]);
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
