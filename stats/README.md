# Bob Work 官网统计

在项目根目录运行 `python stats/preview.py`（Python 3.10+）。打开 [本地官网](http://127.0.0.1:18765/?utm_source=wechat) 后，在 [本地报表](http://127.0.0.1:18765/stats/) 用 admin / preview 登录。该命令只监听本机，使用独立的临时数据库，重启即清空。

## 广播链接

- 微信群用 https://work.bob-api.com/?utm_source=wechat_group
- QQ 群用 https://work.bob-api.com/?utm_source=qq_group
- 站内广播用 https://work.bob-api.com/?utm_source=bob_notice

每次打开页面优先取 utm_source，其次取 ref，再取外站引荐域名，其余记入“直接访问或来源未知”。标签使用 1 到 48 个文字、数字、点、下划线或短横线，避免放入个人信息。每次点击沿用当前页面的渠道。不同批次可用不同标签。

报表以北京时间计算自然日，包含当天。访客按时间范围内的随机浏览器标识去重，同一个人换设备或清空存储会重新计数。点击包括主按钮、菜单和快捷链接，排除校验文件。点击不能证明安装成功。开启 DNT、GPC 或关闭访问统计的浏览器不会上报。客户端事件可能被拦截或模拟。

## 同域部署

GitHub Pages 只能发布 website 下的文件。需要在网站入口将 /stats/ 转发至独立的 WSGI 服务。先部署服务，确认 /stats/ 要求登录，再发布 website/index.html 和 website/usage.js。

在服务器的独立目录放置 app.py 和 report.html。为服务配置 Python 3.10+、SQLite 3.30+ 及 Gunicorn。为非特权服务用户准备可写的持久目录 /var/lib/bobwork-stats。通过服务管理器设置下列环境变量，勿放入静态站或版本库。

| 变量 | 值 |
| --- | --- |
| STATS_PASSWORD | 报表用户 admin 的独立随机密码，留空时拒绝提供报表 |
| STATS_DB | /var/lib/bobwork-stats/usage.sqlite3 |
| STATS_ORIGIN | https://work.bob-api.com（默认值，无末尾斜杠） |

在服务目录运行 `gunicorn --bind 127.0.0.1:18766 --workers 2 app:app`，由进程管理器负责开机启动。需要无流量时也定期清理的部署，每天用相同的环境和用户执行 `python app.py`。服务启动和每次写入时也会删除 90 个自然日之前的统计行。

在 HTTPS 站点的 Nginx server 块中配置以下规则。代理需保留 /stats/ 前缀，CDN 对此路径绕过缓存。建议在入口对写入请求和登录尝试配置限速。

```nginx
location ^~ /stats/ {
    client_max_body_size 1k;
    proxy_pass http://127.0.0.1:18766;
    proxy_set_header Host $host;
    proxy_cache off;
    access_log off;
}
```

发布后在 https://work.bob-api.com/stats/ 登录。首次通过带标签链接访问和点击后，刷新报表核对对应渠道、访客和平台。
