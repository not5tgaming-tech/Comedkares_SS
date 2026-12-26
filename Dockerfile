FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && \
    apt-get install -y mono-complete libsqlite3-dev && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

RUN mcs -nologo -define:SEED_MAIN -reference:System.Web.Extensions.dll -out:SeedDatabase.exe src/SqliteDb.cs src/SeedDatabase.cs
RUN mcs -nologo -reference:System.Web.Extensions.dll -out:SocialSyncServer.exe src/SqliteDb.cs src/SeedDatabase.cs src/SocialSyncServer.cs src/RandomSocialActivity.cs

RUN printf '<configuration><dllmap dll="winsqlite3.dll" target="libsqlite3.so.0"/></configuration>' > SocialSyncServer.exe.config && \
    cp SocialSyncServer.exe.config SeedDatabase.exe.config

ENV SOCIAL_SYNC_DB=/data/social_sync.db
VOLUME ["/data"]
EXPOSE 10000

CMD ["sh", "-c", "exec mono SocialSyncServer.exe --port ${PORT:-8080} --static static --seed seed_data"]