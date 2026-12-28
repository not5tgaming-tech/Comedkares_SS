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

EXPOSE 10000

CMD ["sh", "-c", "if [ ! -f social_sync.db ]; then mono SeedDatabase.exe seed_data social_sync.db; fi && mono SocialSyncServer.exe --port ${PORT:-8080} --db social_sync.db --static static --seed seed_data"]